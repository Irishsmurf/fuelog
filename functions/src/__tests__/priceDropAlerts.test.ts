import { describe, it, expect, vi } from 'vitest';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { type Messaging } from 'firebase-admin/messaging';
import {
    evaluateStationPriceDrop,
    notifyPriceDropSubscribers,
    NINETY_DAYS_MS,
    SEVEN_DAYS_MS,
    MAX_PLAUSIBLE_PRICE,
} from '../priceDropAlerts';

const DAY_MS = 86_400_000;
const BASE_NOW = Date.UTC(2026, 5, 15, 12, 0, 0);

function toMs(v: unknown): number {
    if (typeof v === 'number') return v;
    if (v && typeof (v as { toMillis?: unknown }).toMillis === 'function') {
        return (v as { toMillis: () => number }).toMillis();
    }
    return 0;
}

function createFakeDb(initial: Record<string, Record<string, unknown>> = {}) {
    const store = new Map<string, Record<string, unknown>>(
        Object.entries(initial).map(([k, v]) => [k, { ...v }]),
    );
    const getAllCalls: string[][] = [];

    const makeDocSnap = (path: string) => {
        const id = path.split('/')[1];
        return {
            id,
            ref: docRef(path),
            exists: store.has(path),
            data: () => (store.has(path) ? { ...store.get(path) } : undefined),
        };
    };

    const docRef = (path: string) => ({
        path,
        id: path.split('/')[1],
        get: async () => makeDocSnap(path),
        set: async (data: Record<string, unknown>) => {
            store.set(path, { ...data });
        },
        delete: async () => {
            store.delete(path);
        },
    });

    const buildQuery = (
        col: string,
        filters: Array<[string, unknown]> = [],
        orderField?: string,
        orderDir?: 'asc' | 'desc',
        limitCount?: number,
    ) => ({
        where: (field: string, _op: '==', value: unknown) =>
            buildQuery(col, [...filters, [field, value]], orderField, orderDir, limitCount),
        orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') =>
            buildQuery(col, filters, field, dir, limitCount),
        limit: (n: number) => buildQuery(col, filters, orderField, orderDir, n),
        get: async () => {
            let entries = [...store.entries()]
                .filter(([p]) => p.startsWith(`${col}/`) && p.split('/').length === 2)
                .filter(([, d]) => filters.every(([f, v]) => d[f] === v));

            if (orderField) {
                entries = entries.sort(([, a], [, b]) => {
                    const diff = toMs(a[orderField]) - toMs(b[orderField]);
                    return orderDir === 'desc' ? -diff : diff;
                });
            }

            if (typeof limitCount === 'number') {
                entries = entries.slice(0, limitCount);
            }

            const docs = entries.map(([p, d]) => ({
                id: p.split('/')[1],
                ref: docRef(p),
                exists: true,
                data: () => ({ ...d }),
            }));
            return { docs, empty: docs.length === 0, size: docs.length };
        },
    });

    const db = {
        collection: (col: string) => ({
            doc: (id: string) => docRef(`${col}/${id}`),
            ...buildQuery(col),
        }),
        getAll: async (...refs: Array<{ path: string }>) => {
            getAllCalls.push(refs.map((r) => r.path));
            return refs.map((r) => makeDocSnap(r.path));
        },
        runTransaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
            const pendingWrites: Array<() => void> = [];
            const result = await fn({
                get: async (r: { path: string }) => makeDocSnap(r.path),
                set: (r: { path: string }, data: Record<string, unknown>) => {
                    pendingWrites.push(() => store.set(r.path, { ...data }));
                },
            });
            for (const write of pendingWrites) write();
            return result;
        },
    };

    return {
        db: db as unknown as Firestore,
        store,
        getAllCalls,
    };
}

function makeBaselineLog(
    userId: string,
    pricePerLitre: number,
    daysAgo: number,
    over: Record<string, unknown> = {},
) {
    const litres = 40;
    return {
        userId,
        stationId: 's1',
        cost: Number((pricePerLitre * litres).toFixed(4)),
        fuelAmountLiters: litres,
        homeCurrency: 'EUR',
        timestamp: Timestamp.fromMillis(BASE_NOW - daysAgo * DAY_MS),
        ...over,
    };
}

describe('evaluateStationPriceDrop', () => {
    it('computes exact odd and even medians regardless of input order', () => {
        const odd = [1.9, 1.7, 1.8];
        const oddCopy = [...odd];
        const resOdd = evaluateStationPriceDrop(1.71, odd, 5);
        expect(odd).toEqual(oddCopy);
        expect(resOdd).toEqual({ triggered: true, medianPrice: 1.8, dropPct: 5 });

        const resEven = evaluateStationPriceDrop(1.7575, [2.0, 1.7, 1.9, 1.8], 5);
        expect(resEven).toEqual({ triggered: true, medianPrice: 1.85, dropPct: 5 });
    });

    it('requires at least 3 finite positive baseline samples', () => {
        expect(evaluateStationPriceDrop(1.5, [1.8, 1.9], 5)).toEqual({
            triggered: false,
            medianPrice: null,
            dropPct: null,
        });
        expect(
            evaluateStationPriceDrop(1.5, [1.8, 1.9, 0, -1, Number.NaN, Number.POSITIVE_INFINITY], 5),
        ).toEqual({
            triggered: false,
            medianPrice: null,
            dropPct: null,
        });
    });

    it('enforces 3%, 5%, and 10% threshold boundaries accurately', () => {
        const baseline = [2.0, 2.0, 2.0];

        expect(evaluateStationPriceDrop(1.941, baseline, 3).triggered).toBe(false);
        expect(evaluateStationPriceDrop(1.94, baseline, 3)).toEqual({
            triggered: true,
            medianPrice: 2,
            dropPct: 3,
        });

        expect(evaluateStationPriceDrop(1.901, baseline, 5).triggered).toBe(false);
        expect(evaluateStationPriceDrop(1.9, baseline, 5)).toEqual({
            triggered: true,
            medianPrice: 2,
            dropPct: 5,
        });

        // 2.00 -> 1.80 is subject to IEEE-754 (9.999999999999998) if not epsilon-guarded
        expect(evaluateStationPriceDrop(1.801, baseline, 10).triggered).toBe(false);
        expect(evaluateStationPriceDrop(1.8, baseline, 10)).toEqual({
            triggered: true,
            medianPrice: 2,
            dropPct: 10,
        });

        // Price increase yields negative dropPct and does not trigger
        expect(evaluateStationPriceDrop(2.1, baseline, 3)).toEqual({
            triggered: false,
            medianPrice: 2,
            dropPct: -5,
        });
    });

    it('returns null evaluation when newPricePerLitre or thresholdPct is invalid', () => {
        const baseline = [1.8, 1.85, 1.9];
        for (const badPrice of [0, -1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(evaluateStationPriceDrop(badPrice, baseline, 5)).toEqual({
                triggered: false,
                medianPrice: null,
                dropPct: null,
            });
        }
        for (const badThreshold of [0, 0.9, 50.1, Number.NaN]) {
            expect(evaluateStationPriceDrop(1.5, baseline, badThreshold)).toEqual({
                triggered: false,
                medianPrice: null,
                dropPct: null,
            });
        }
    });
});

describe('notifyPriceDropSubscribers', () => {
    it('skips imported logs immediately', async () => {
        const { db } = createFakeDb();
        const send = vi.fn();
        const res = await notifyPriceDropSubscribers(
            db,
            { send } as unknown as Messaging,
            {
                logId: 'l_new',
                stationId: 's1',
                loggerUserId: 'u_logger',
                newPricePerLitre: 1.5,
                currency: 'EUR',
                timestampMs: BASE_NOW,
                source: 'import',
                nowMs: BASE_NOW,
            },
        );
        expect(res).toEqual({ sent: 0, evaluated: 0, skippedReason: 'import' });
        expect(send).not.toHaveBeenCalled();
    });

    it('skips stale logs older than 7 days', async () => {
        const { db } = createFakeDb();
        const send = vi.fn();
        const res = await notifyPriceDropSubscribers(
            db,
            { send } as unknown as Messaging,
            {
                logId: 'l_new',
                stationId: 's1',
                loggerUserId: 'u_logger',
                newPricePerLitre: 1.5,
                currency: 'EUR',
                timestampMs: BASE_NOW - SEVEN_DAYS_MS - 1,
                nowMs: BASE_NOW,
            },
        );
        expect(res).toEqual({ sent: 0, evaluated: 0, skippedReason: 'stale' });
        expect(send).not.toHaveBeenCalled();
    });

    it('skips invalid inputs cleanly', async () => {
        const { db } = createFakeDb();
        const send = vi.fn();
        const messaging = { send } as unknown as Messaging;

        const cases = [
            { stationId: '', currency: 'EUR', newPricePerLitre: 1.5, timestampMs: BASE_NOW },
            { stationId: 's1', currency: '', newPricePerLitre: 1.5, timestampMs: BASE_NOW },
            { stationId: 's1', currency: 'EUR', newPricePerLitre: 0, timestampMs: BASE_NOW },
            { stationId: 's1', currency: 'EUR', newPricePerLitre: MAX_PLAUSIBLE_PRICE, timestampMs: BASE_NOW },
            { stationId: 's1', currency: 'EUR', newPricePerLitre: 1.5, timestampMs: 0 },
        ];

        for (const over of cases) {
            const res = await notifyPriceDropSubscribers(db, messaging, {
                logId: 'l_new',
                loggerUserId: 'u_logger',
                nowMs: BASE_NOW,
                ...over,
            });
            expect(res).toEqual({ sent: 0, evaluated: 0, skippedReason: 'invalid' });
        }
        expect(send).not.toHaveBeenCalled();
    });

    it('excludes the logger, filters currency mismatches, and requires >= 3 baseline samples', async () => {
        const { db } = createFakeDb({
            'stations/s1': { name: 'Circle K M50' },
            'userProfiles/u_logger': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'userProfiles/u_gbp': { homeCurrency: 'GBP', priceDropAlertsEnabled: true },
            'userProfiles/u_eur': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            // The current log itself must be excluded from baseline
            'fuelLogs/l_new': makeBaselineLog('u_logger', 1.5, 0),
            // Two EUR logs + two GBP logs -> only 2 EUR baseline logs (< 3)
            'fuelLogs/b1': makeBaselineLog('u_logger', 1.8, 5),
            'fuelLogs/b2': makeBaselineLog('u_eur', 1.8, 10),
            'fuelLogs/b_gbp1': makeBaselineLog('u_gbp', 1.8, 12, { homeCurrency: 'GBP' }),
            // Legacy GBP log without homeCurrency on the log doc (resolved from userProfile)
            'fuelLogs/b_gbp2': makeBaselineLog('u_gbp', 1.8, 15, { homeCurrency: undefined }),
            'fcmTokens/tok_eur': { userId: 'u_eur', token: 'tok-eur', platform: 'web' },
            'fcmTokens/tok_gbp': { userId: 'u_gbp', token: 'tok-gbp', platform: 'web' },
        });
        const send = vi.fn();

        const insufficient = await notifyPriceDropSubscribers(
            db,
            { send } as unknown as Messaging,
            {
                logId: 'l_new',
                stationId: 's1',
                loggerUserId: 'u_logger',
                newPricePerLitre: 1.5,
                currency: 'EUR',
                timestampMs: BASE_NOW,
                nowMs: BASE_NOW,
            },
        );
        expect(insufficient).toEqual({
            sent: 0,
            evaluated: 0,
            skippedReason: 'insufficient_baseline',
        });

        // Add a 3rd EUR baseline log (by logger), plus an out-of-window log (>90d)
        const { db: db2 } = createFakeDb({
            'stations/s1': { name: 'Circle K M50' },
            'userProfiles/u_logger': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'userProfiles/u_gbp': { homeCurrency: 'GBP', priceDropAlertsEnabled: true },
            'fuelLogs/l_new': makeBaselineLog('u_logger', 1.5, 0),
            'fuelLogs/b1': makeBaselineLog('u_logger', 1.8, 5),
            'fuelLogs/b2': makeBaselineLog('u_logger', 1.8, 10),
            'fuelLogs/b3': makeBaselineLog('u_logger', 1.8, 20),
            'fuelLogs/b_old': makeBaselineLog('u_eur_old', 1.8, 91),
            'fuelLogs/b_gbp': makeBaselineLog('u_gbp', 1.8, 12, { homeCurrency: 'GBP' }),
            'userProfiles/u_eur_old': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'fcmTokens/tok_logger': { userId: 'u_logger', token: 'tok-logger', platform: 'web' },
            'fcmTokens/tok_gbp': { userId: 'u_gbp', token: 'tok-gbp', platform: 'web' },
            'fcmTokens/tok_old': { userId: 'u_eur_old', token: 'tok-old', platform: 'web' },
        });

        // Logger is excluded and the only other EUR log is >90d old -> no subscribers
        const noSubs = await notifyPriceDropSubscribers(
            db2,
            { send } as unknown as Messaging,
            {
                logId: 'l_new',
                stationId: 's1',
                loggerUserId: 'u_logger',
                newPricePerLitre: 1.5,
                currency: 'EUR',
                timestampMs: BASE_NOW,
                nowMs: BASE_NOW,
            },
        );
        expect(noSubs).toEqual({
            sent: 0,
            evaluated: 0,
            skippedReason: 'no_subscribers',
        });
        expect(send).not.toHaveBeenCalled();
    });

    it('respects opted-out profiles and per-user thresholds, and dispatches formatted pushes', async () => {
        // Median of [1.80, 1.80, 1.80] = 1.80. New price 1.71 = 5% drop.
        const { db } = createFakeDb({
            'stations/s1': { name: 'Applegreen Naas' },
            'userProfiles/u_optout': { homeCurrency: 'EUR', priceDropAlertsEnabled: false },
            'userProfiles/u_3pct': { homeCurrency: 'EUR', priceDropAlertsEnabled: true, priceDropThresholdPct: 3 },
            'userProfiles/u_10pct': { homeCurrency: 'EUR', priceDropAlertsEnabled: true, priceDropThresholdPct: 10 },
            'userProfiles/u_default': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'fuelLogs/l_new': makeBaselineLog('u_logger', 1.71, 0),
            'fuelLogs/b1': makeBaselineLog('u_optout', 1.8, 5),
            'fuelLogs/b2': makeBaselineLog('u_3pct', 1.8, 10),
            'fuelLogs/b3': makeBaselineLog('u_10pct', 1.8, 15),
            'fuelLogs/b4': makeBaselineLog('u_default', 1.8, 20),
            'fcmTokens/t_optout': { userId: 'u_optout', token: 'tok-optout', platform: 'web' },
            'fcmTokens/t_3pct': { userId: 'u_3pct', token: 'tok-3pct', platform: 'web' },
            'fcmTokens/t_10pct': { userId: 'u_10pct', token: 'tok-10pct', platform: 'web' },
            'fcmTokens/t_default': { userId: 'u_default', token: 'tok-default', platform: 'web' },
        });
        const send = vi.fn().mockResolvedValue('msg-id');

        const res = await notifyPriceDropSubscribers(
            db,
            { send } as unknown as Messaging,
            {
                logId: 'l_new',
                stationId: 's1',
                loggerUserId: 'u_logger',
                newPricePerLitre: 1.71,
                currency: 'EUR',
                timestampMs: BASE_NOW,
                nowMs: BASE_NOW,
            },
        );

        expect(res).toEqual({ sent: 2, evaluated: 3 });
        expect(send).toHaveBeenCalledTimes(2);
        const sentTokens = send.mock.calls.map((c) => c[0].token);
        expect(sentTokens).toEqual(expect.arrayContaining(['tok-3pct', 'tok-default']));
        expect(sentTokens).not.toContain('tok-optout');
        expect(sentTokens).not.toContain('tok-10pct');

        const payload = send.mock.calls[0][0];
        expect(payload.notification.title).toContain('Applegreen Naas');
        expect(payload.notification.body).toContain('EUR 1.710/L');
        expect(payload.notification.body).toContain('5%');
        expect(payload.webpush.fcmOptions.link).toBe('https://fuelog.app/stations');
    });

    it('enforces atomic 7-day cooldown per (user, station) and allows alerts after 7 days', async () => {
        const { db, store } = createFakeDb({
            'stations/s1': { brand: 'Maxol' },
            'userProfiles/u_sub': { homeCurrency: 'EUR', priceDropAlertsEnabled: true, priceDropThresholdPct: 5 },
            'fuelLogs/b1': makeBaselineLog('u_sub', 1.8, 10),
            'fuelLogs/b2': makeBaselineLog('u_sub', 1.8, 20),
            'fuelLogs/b3': makeBaselineLog('u_sub', 1.8, 30),
            'fcmTokens/t_sub': { userId: 'u_sub', token: 'tok-sub', platform: 'web' },
        });
        const send = vi.fn().mockResolvedValue('msg-id');
        const messaging = { send } as unknown as Messaging;

        const first = await notifyPriceDropSubscribers(db, messaging, {
            logId: 'l1',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.6,
            currency: 'EUR',
            timestampMs: BASE_NOW,
            nowMs: BASE_NOW,
        });
        expect(first).toEqual({ sent: 1, evaluated: 1 });
        expect(store.get('priceDropAlerts/u_sub_s1')).toMatchObject({
            userId: 'u_sub',
            stationId: 's1',
            currency: 'EUR',
            pricePerLitre: 1.6,
            medianPrice: 1.8,
        });
        expect(send.mock.calls[0][0].notification.title).toContain('Maxol');

        // 6 days later: blocked by cooldown
        const sixDaysLater = BASE_NOW + SEVEN_DAYS_MS - 1000;
        const second = await notifyPriceDropSubscribers(db, messaging, {
            logId: 'l2',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.55,
            currency: 'EUR',
            timestampMs: sixDaysLater,
            nowMs: sixDaysLater,
        });
        expect(second).toEqual({ sent: 0, evaluated: 1 });
        expect(send).toHaveBeenCalledTimes(1);

        // Exactly 7 days later: cooldown expired, sends again
        const sevenDaysLater = BASE_NOW + SEVEN_DAYS_MS;
        const third = await notifyPriceDropSubscribers(db, messaging, {
            logId: 'l3',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.55,
            currency: 'EUR',
            timestampMs: sevenDaysLater,
            nowMs: sevenDaysLater,
        });
        expect(third).toEqual({ sent: 1, evaluated: 1 });
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('cleans up unregistered and invalid FCM tokens while preserving valid tokens', async () => {
        const { db, store } = createFakeDb({
            'userProfiles/u_sub': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'fuelLogs/b1': makeBaselineLog('u_sub', 2.0, 5),
            'fuelLogs/b2': makeBaselineLog('u_sub', 2.0, 10),
            'fuelLogs/b3': makeBaselineLog('u_sub', 2.0, 15),
            'fcmTokens/tok_ok': { userId: 'u_sub', token: 'tok-ok', platform: 'web' },
            'fcmTokens/tok_unreg': { userId: 'u_sub', token: 'tok-unreg', platform: 'web' },
            'fcmTokens/tok_invalid': { userId: 'u_sub', token: 'tok-invalid', platform: 'web' },
            'fcmTokens/tok_transient': { userId: 'u_sub', token: 'tok-transient', platform: 'web' },
        });

        const send = vi.fn(async ({ token }: { token: string }) => {
            if (token === 'tok-unreg') {
                throw Object.assign(new Error('Not registered'), {
                    code: 'messaging/registration-token-not-registered',
                });
            }
            if (token === 'tok-invalid') {
                throw Object.assign(new Error('Invalid'), {
                    errorInfo: { code: 'messaging/invalid-registration-token' },
                });
            }
            if (token === 'tok-transient') {
                throw Object.assign(new Error('Unavailable'), {
                    code: 'messaging/server-unavailable',
                });
            }
            return 'msg-ok';
        });

        const res = await notifyPriceDropSubscribers(db, { send } as unknown as Messaging, {
            logId: 'l_new',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.8,
            currency: 'EUR',
            timestampMs: BASE_NOW,
            nowMs: BASE_NOW,
        });

        expect(res).toEqual({ sent: 1, evaluated: 1 });
        expect(send).toHaveBeenCalledTimes(4);
        expect(send.mock.calls[0][0].notification.title).toContain('Fuel station');
        expect(store.has('fcmTokens/tok_ok')).toBe(true);
        expect(store.has('fcmTokens/tok_transient')).toBe(true);
        expect(store.has('fcmTokens/tok_unreg')).toBe(false);
        expect(store.has('fcmTokens/tok_invalid')).toBe(false);
    });

    it('batches userProfiles reads in chunks of 100 via db.getAll and respects 90d window boundary', async () => {
        const initial: Record<string, Record<string, unknown>> = {
            'stations/s1': { name: 'Bulk Station' },
        };
        for (let i = 1; i <= 105; i++) {
            const uid = `u_${i}`;
            initial[`userProfiles/${uid}`] = {
                homeCurrency: 'EUR',
                priceDropAlertsEnabled: i === 105,
                priceDropThresholdPct: 5,
            };
            initial[`fuelLogs/b_${i}`] = makeBaselineLog(uid, 2.0, 1);
            if (i === 105) {
                initial[`fcmTokens/tok_${i}`] = { userId: uid, token: `tok-${i}`, platform: 'web' };
            }
        }
        // Baseline log right on the 90-day boundary is included; 1ms older is excluded
        initial['fuelLogs/exact_90d'] = {
            userId: 'u_boundary',
            stationId: 's1',
            cost: 80,
            fuelAmountLiters: 40,
            homeCurrency: 'EUR',
            timestamp: Timestamp.fromMillis(BASE_NOW - NINETY_DAYS_MS),
        };
        initial['userProfiles/u_boundary'] = { homeCurrency: 'EUR', priceDropAlertsEnabled: false };

        const { db, getAllCalls } = createFakeDb(initial);
        const send = vi.fn().mockResolvedValue('msg-id');

        const res = await notifyPriceDropSubscribers(db, { send } as unknown as Messaging, {
            logId: 'l_new',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.8,
            currency: 'EUR',
            timestampMs: BASE_NOW,
            nowMs: BASE_NOW,
        });

        expect(res).toEqual({ sent: 1, evaluated: 1 });
        expect(getAllCalls.length).toBe(2);
        expect(getAllCalls[0].length).toBe(100);
        expect(getAllCalls[1].length).toBe(6); // 5 remaining + u_boundary
    });

    it('does not acquire cooldown when a subscriber has zero valid fcmTokens', async () => {
        const { db, store } = createFakeDb({
            'stations/s1': { name: 'Circle K' },
            'userProfiles/u_no_tok': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'userProfiles/u_empty_tok': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'fuelLogs/b1': makeBaselineLog('u_no_tok', 2.0, 5),
            'fuelLogs/b2': makeBaselineLog('u_empty_tok', 2.0, 10),
            'fuelLogs/b3': makeBaselineLog('u_no_tok', 2.0, 15),
            'fcmTokens/tok_invalid_empty': { userId: 'u_empty_tok', token: '', platform: 'web' },
        });
        const send = vi.fn().mockResolvedValue('msg-id');

        const first = await notifyPriceDropSubscribers(db, { send } as unknown as Messaging, {
            logId: 'l_new',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.8,
            currency: 'EUR',
            timestampMs: BASE_NOW,
            nowMs: BASE_NOW,
        });

        expect(first).toEqual({ sent: 0, evaluated: 2 });
        expect(send).not.toHaveBeenCalled();
        expect(store.has('priceDropAlerts/u_no_tok_s1')).toBe(false);
        expect(store.has('priceDropAlerts/u_empty_tok_s1')).toBe(false);

        // Once the subscriber registers a valid token within 7 days, they can still be alerted
        store.set('fcmTokens/tok_valid', { userId: 'u_no_tok', token: 'tok-valid', platform: 'web' });
        const second = await notifyPriceDropSubscribers(db, { send } as unknown as Messaging, {
            logId: 'l_new2',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.8,
            currency: 'EUR',
            timestampMs: BASE_NOW + DAY_MS,
            nowMs: BASE_NOW + DAY_MS,
        });
        expect(second).toEqual({ sent: 1, evaluated: 2 });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('rolls back cooldown doc when all pushes fail due to transient errors (deleting new doc or restoring prior doc)', async () => {
        const priorAlert = {
            userId: 'u_sub',
            stationId: 's1',
            lastNotifiedAt: Timestamp.fromMillis(BASE_NOW - 10 * DAY_MS),
            pricePerLitre: 1.75,
            medianPrice: 1.9,
            dropPct: 7.89,
            currency: 'EUR',
        };
        const { db, store } = createFakeDb({
            'stations/s1': { name: 'Topaz' },
            'userProfiles/u_sub': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'userProfiles/u_new': { homeCurrency: 'EUR', priceDropAlertsEnabled: true },
            'fuelLogs/b1': makeBaselineLog('u_sub', 2.0, 5),
            'fuelLogs/b2': makeBaselineLog('u_new', 2.0, 10),
            'fuelLogs/b3': makeBaselineLog('u_sub', 2.0, 15),
            'fcmTokens/tok_sub': { userId: 'u_sub', token: 'tok-sub', platform: 'web' },
            'fcmTokens/tok_new': { userId: 'u_new', token: 'tok-new', platform: 'web' },
            'priceDropAlerts/u_sub_s1': priorAlert,
        });

        const send = vi
            .fn()
            .mockRejectedValueOnce(Object.assign(new Error('Unavailable'), { code: 'messaging/server-unavailable' }))
            .mockRejectedValueOnce(Object.assign(new Error('Invalid arg'), { code: 'messaging/invalid-argument' }));

        const first = await notifyPriceDropSubscribers(db, { send } as unknown as Messaging, {
            logId: 'l_new',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.8,
            currency: 'EUR',
            timestampMs: BASE_NOW,
            nowMs: BASE_NOW,
        });

        expect(first).toEqual({ sent: 0, evaluated: 2 });
        // u_new had no prior doc -> rolled back via delete()
        expect(store.has('priceDropAlerts/u_new_s1')).toBe(false);
        // u_sub had an expired prior doc -> restored via set()
        expect(store.get('priceDropAlerts/u_sub_s1')).toEqual(priorAlert);

        // Once messaging recovers, both subscribers are eligible immediately
        const healthySend = vi.fn().mockResolvedValue('msg-ok');
        const retry = await notifyPriceDropSubscribers(db, { send: healthySend } as unknown as Messaging, {
            logId: 'l_retry',
            stationId: 's1',
            loggerUserId: 'u_logger',
            newPricePerLitre: 1.8,
            currency: 'EUR',
            timestampMs: BASE_NOW + 60_000,
            nowMs: BASE_NOW + 60_000,
        });
        expect(retry).toEqual({ sent: 2, evaluated: 2 });
        expect(healthySend).toHaveBeenCalledTimes(2);
    });
});
