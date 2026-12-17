import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

const {
    mockNotifyPriceDropSubscribers,
    mockLoggerError,
    mockMessaging,
} = vi.hoisted(() => ({
    mockNotifyPriceDropSubscribers: vi.fn(),
    mockLoggerError: vi.fn(),
    mockMessaging: { send: vi.fn() },
}));

vi.mock('firebase-functions/v2/firestore', () => ({
    onDocumentWritten: vi.fn((_path: string, handler: (event: unknown) => Promise<void>) => handler),
}));

vi.mock('firebase-admin/firestore', async (importOriginal) => {
    const actual = await importOriginal<typeof import('firebase-admin/firestore')>();
    return {
        ...actual,
        getFirestore: vi.fn(),
    };
});

vi.mock('firebase-admin/messaging', () => ({
    getMessaging: vi.fn(() => mockMessaging),
}));

vi.mock('firebase-functions/logger', () => ({
    error: mockLoggerError,
    warn: vi.fn(),
    info: vi.fn(),
}));

vi.mock('../priceDropAlerts', () => ({
    notifyPriceDropSubscribers: mockNotifyPriceDropSubscribers,
}));

import {
    applyContribution,
    contributionOf,
    handleLogWrite,
    handleLogWriteWithDetails,
    updateStationStats,
    type PriceStats,
} from '../stationStats';

const ts = (ms: number) => ({ toMillis: () => ms });
const log = (over: Record<string, unknown> = {}) => ({
    userId: 'u1', stationId: 's1', cost: 60, fuelAmountLiters: 40, timestamp: ts(1000), ...over,
});

describe('contributionOf', () => {
    it('computes price per litre in the owner home currency', () => {
        expect(contributionOf(log(), 'EUR')).toEqual({ stationId: 's1', currency: 'EUR', pricePerLitre: 1.5, at: 1000 });
    });

    it('ignores logs without a station or with unusable numbers', () => {
        expect(contributionOf(log({ stationId: undefined }), 'EUR')).toBeNull();
        expect(contributionOf(log({ fuelAmountLiters: 0 }), 'EUR')).toBeNull();
        expect(contributionOf(log({ cost: -1 }), 'EUR')).toBeNull();
        expect(contributionOf(log({ cost: '60' }), 'EUR')).toBeNull();
        expect(contributionOf(undefined, 'EUR')).toBeNull();
    });
});

describe('applyContribution', () => {
    const add = (price: number, at: number, currency = 'EUR') => ({ stationId: 's1', currency, pricePerLitre: price, at });

    it('adds, edits and removes symmetrically', () => {
        let s: PriceStats = {};
        s = applyContribution(s, null, add(1.5, 1));
        s = applyContribution(s, null, add(1.7, 2));
        expect(s.EUR).toMatchObject({ count: 2, avgPrice: 1.6, lastPrice: 1.7, lastAt: 2 });

        // Edit the second log's price.
        s = applyContribution(s, add(1.7, 2), add(1.9, 2));
        expect(s.EUR).toMatchObject({ count: 2, avgPrice: 1.7 });

        // Delete both.
        s = applyContribution(s, add(1.9, 2), null);
        s = applyContribution(s, add(1.5, 1), null);
        expect(s.EUR).toMatchObject({ count: 0, total: 0, avgPrice: 0, lastPrice: null });
    });

    it('keeps currencies separate', () => {
        let s: PriceStats = {};
        s = applyContribution(s, null, add(1.5, 1, 'EUR'));
        s = applyContribution(s, null, add(1.3, 2, 'GBP'));
        expect(s.EUR.avgPrice).toBe(1.5);
        expect(s.GBP.avgPrice).toBe(1.3);
    });

    it('does not let an older back-dated log overwrite lastPrice', () => {
        let s: PriceStats = {};
        s = applyContribution(s, null, add(1.8, 10));
        s = applyContribution(s, null, add(1.2, 5));
        expect(s.EUR.lastPrice).toBe(1.8);
    });

    it('never goes negative when removing from empty stats', () => {
        expect(applyContribution({}, add(1.5, 1), null)).toEqual({});
    });
});

/** Minimal in-memory Firestore for the transaction path. */
function fakeDb(initial: Record<string, Record<string, unknown>>) {
    const store = new Map(Object.entries(initial));
    const docGetCounts = new Map<string, number>();
    const ref = (path: string) => ({ path });
    const db = {
        collection: (c: string) => ({
            doc: (id: string) => {
                const path = `${c}/${id}`;
                return {
                    ...ref(path),
                    get: async () => {
                        docGetCounts.set(path, (docGetCounts.get(path) ?? 0) + 1);
                        return snap(path);
                    },
                    set: async (data: Record<string, unknown>) => {
                        store.set(path, data);
                    },
                };
            },
        }),
        runTransaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({
            get: async (r: { path: string }) => snap(r.path),
            update: (r: { path: string }, data: Record<string, unknown>) => store.set(r.path, { ...store.get(r.path), ...data }),
            set: (r: { path: string }, data: Record<string, unknown>) => store.set(r.path, data),
        }),
    };
    function snap(path: string) {
        return { exists: store.has(path), data: () => store.get(path) };
    }
    return { db: db as unknown as Firestore, store, docGetCounts };
}

describe('handleLogWrite', () => {
    const base = () => ({
        'userProfiles/u1': { homeCurrency: 'EUR' },
        'stations/s1': { name: 'S1' },
        'stations/s2': { name: 'S2' },
    });

    it('applies a create once, even if the event is redelivered', async () => {
        const { db, store } = fakeDb(base());
        expect(await handleLogWrite(db, 'e1', undefined, log())).toBe('applied');
        expect(await handleLogWrite(db, 'e1', undefined, log())).toBe('duplicate');
        expect((store.get('stations/s1')!.priceStats as PriceStats).EUR.count).toBe(1);
    });

    it('moves the contribution when a log is re-linked to another station', async () => {
        const { db, store } = fakeDb(base());
        await handleLogWrite(db, 'e1', undefined, log());
        await handleLogWrite(db, 'e2', log(), log({ stationId: 's2' }));
        expect((store.get('stations/s1')!.priceStats as PriceStats).EUR.count).toBe(0);
        expect((store.get('stations/s2')!.priceStats as PriceStats).EUR.count).toBe(1);
    });

    it('skips writes that do not change the contribution (e.g. odometer edits)', async () => {
        const { db } = fakeDb(base());
        expect(await handleLogWrite(db, 'e1', log(), log({ odometerKm: 1234 }))).toBe('skipped');
        expect(await handleLogWrite(db, 'e2', { userId: 'u1' }, { userId: 'u1', cost: 5 })).toBe('skipped');
    });

    it('buckets by the owner home currency', async () => {
        const { db, store } = fakeDb({ ...base(), 'userProfiles/u1': { homeCurrency: 'GBP' } });
        await handleLogWrite(db, 'e1', undefined, log());
        expect(Object.keys(store.get('stations/s1')!.priceStats as PriceStats)).toEqual(['GBP']);
    });

    it('ignores logs pointing at a station document that does not exist', async () => {
        const { db, store } = fakeDb(base());
        await handleLogWrite(db, 'e1', undefined, log({ stationId: 'missing' }));
        expect(store.has('stations/missing')).toBe(false);
    });

    it('updates the log-stamped homeCurrency bucket on edit/delete even after profile homeCurrency changes', async () => {
        const { db, store } = fakeDb(base());
        const eurLog = log({ homeCurrency: 'EUR', cost: 60, fuelAmountLiters: 40 });
        await handleLogWrite(db, 'e1', undefined, eurLog);
        expect((store.get('stations/s1')!.priceStats as PriceStats).EUR).toMatchObject({ count: 1, avgPrice: 1.5 });

        // User switches profile currency to GBP.
        store.set('userProfiles/u1', { homeCurrency: 'GBP' });

        // Edit the EUR-stamped log -> updates EUR, does not touch GBP.
        const editedEurLog = log({ homeCurrency: 'EUR', cost: 64, fuelAmountLiters: 40 });
        await handleLogWrite(db, 'e2', eurLog, editedEurLog);
        const afterEdit = store.get('stations/s1')!.priceStats as PriceStats;
        expect(afterEdit.EUR).toMatchObject({ count: 1, avgPrice: 1.6 });
        expect(afterEdit.GBP).toBeUndefined();

        // Delete the EUR-stamped log -> removes from EUR, does not touch GBP.
        await handleLogWrite(db, 'e3', editedEurLog, undefined);
        const afterDelete = store.get('stations/s1')!.priceStats as PriceStats;
        expect(afterDelete.EUR).toMatchObject({ count: 0, avgPrice: 0, lastPrice: null });
        expect(afterDelete.GBP).toBeUndefined();
    });
});

describe('planStationStats (rebuild script planner)', () => {
    it('matches what the trigger produces incrementally', async () => {
        const { planStationStats } = await import('../stationStats');
        const logs = [
            log({ cost: 60, fuelAmountLiters: 40, timestamp: ts(1) }),
            log({ cost: 70, fuelAmountLiters: 40, timestamp: ts(2) }),
            log({ userId: 'u2', cost: 50, fuelAmountLiters: 40, timestamp: ts(3) }),
            log({ stationId: undefined }),
        ];
        const plan = planStationStats(logs, new Map([['u1', 'EUR'], ['u2', 'GBP']]));
        expect(plan.get('s1')).toEqual({
            EUR: { count: 2, total: 3.25, avgPrice: 1.625, lastPrice: 1.75, lastAt: 2 },
            GBP: { count: 1, total: 1.25, avgPrice: 1.25, lastPrice: 1.25, lastAt: 3 },
        });
    });
});

describe('runPendingMigrations', () => {
    it('runs each migration once and records completion', async () => {
        const { runPendingMigrations } = await import('../migrations');
        const { db, store } = fakeDb({});
        let calls = 0;
        const migrations = [{ id: 'm1', run: async () => { calls++; return { ok: true }; } }];
        expect(await runPendingMigrations(db, migrations)).toEqual(['m1']);
        expect(await runPendingMigrations(db, migrations)).toEqual([]);
        expect(calls).toBe(1);
        expect(store.get('migrations/m1')).toMatchObject({ ok: true });
    });
});

describe('handleLogWriteWithDetails & updateStationStats trigger', () => {
    const triggerHandler = updateStationStats as unknown as (event: unknown) => Promise<void>;

    const makeEvent = (
        eventId: string,
        logId: string,
        before: Record<string, unknown> | undefined,
        after: Record<string, unknown> | undefined,
    ) => ({
        id: eventId,
        params: { logId },
        data: {
            before: { data: () => before },
            after: { data: () => after },
        },
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mockNotifyPriceDropSubscribers.mockResolvedValue({ sent: 0, evaluated: 0 });
    });

    it('returns status and applied contribution from handleLogWriteWithDetails', async () => {
        const { db } = fakeDb({
            'userProfiles/u1': { homeCurrency: 'EUR' },
            'stations/s1': { name: 'S1' },
        });
        expect(await handleLogWriteWithDetails(db, 'e1', undefined, log())).toEqual({
            status: 'applied',
            added: { stationId: 's1', currency: 'EUR', pricePerLitre: 1.5, at: 1000 },
        });
        expect(await handleLogWriteWithDetails(db, 'e1', undefined, log())).toEqual({
            status: 'duplicate',
            added: null,
        });
        expect(await handleLogWriteWithDetails(db, 'e2', log(), log({ odometerKm: 999 }))).toEqual({
            status: 'skipped',
            added: null,
        });
    });

    it('invokes notifyPriceDropSubscribers on applied log without re-reading userProfiles', async () => {
        const { db, docGetCounts } = fakeDb({
            'userProfiles/u1': { homeCurrency: 'GBP' },
            'stations/s1': { name: 'S1' },
        });
        vi.mocked(getFirestore).mockReturnValue(db);

        await triggerHandler(makeEvent('evt-1', 'log-1', undefined, log({ source: 'manual' })));

        expect(docGetCounts.get('userProfiles/u1')).toBe(1);
        expect(mockNotifyPriceDropSubscribers).toHaveBeenCalledTimes(1);
        expect(mockNotifyPriceDropSubscribers).toHaveBeenCalledWith(db, mockMessaging, {
            logId: 'log-1',
            stationId: 's1',
            loggerUserId: 'u1',
            newPricePerLitre: 1.5,
            currency: 'GBP',
            timestampMs: 1000,
            source: 'manual',
        });
    });

    it('does not invoke notifyPriceDropSubscribers for deleted logs (added is null), duplicates, or skipped writes', async () => {
        const { db } = fakeDb({
            'userProfiles/u1': { homeCurrency: 'EUR' },
            'stations/s1': { name: 'S1' },
        });
        vi.mocked(getFirestore).mockReturnValue(db);

        await triggerHandler(makeEvent('evt-create', 'log-1', undefined, log()));
        mockNotifyPriceDropSubscribers.mockClear();

        // Duplicate redelivery
        await triggerHandler(makeEvent('evt-create', 'log-1', undefined, log()));
        // Skipped non-price edit
        await triggerHandler(makeEvent('evt-skip', 'log-1', log(), log({ odometerKm: 5000 })));
        // Deletion (applied, added === null)
        await triggerHandler(makeEvent('evt-delete', 'log-1', log(), undefined));

        expect(mockNotifyPriceDropSubscribers).not.toHaveBeenCalled();
    });

    it('catches and logs errors from notifyPriceDropSubscribers without throwing', async () => {
        const { db, store } = fakeDb({
            'userProfiles/u1': { homeCurrency: 'EUR' },
            'stations/s1': { name: 'S1' },
        });
        vi.mocked(getFirestore).mockReturnValue(db);
        const boom = new Error('FCM outage');
        mockNotifyPriceDropSubscribers.mockRejectedValueOnce(boom);

        await expect(
            triggerHandler(makeEvent('evt-err', 'log-err', undefined, log())),
        ).resolves.toBeUndefined();

        expect(mockLoggerError).toHaveBeenCalledWith('Failed to dispatch price drop alerts', boom);
        expect((store.get('stations/s1')!.priceStats as PriceStats).EUR.count).toBe(1);
    });
});
