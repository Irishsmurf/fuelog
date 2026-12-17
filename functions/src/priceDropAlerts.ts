// functions/src/priceDropAlerts.ts
//
// Evaluates station-level fuel price drops against a 90-day same-currency
// median baseline and sends opt-in FCM push notifications to recent visitors
// of that station, gated by an atomic 7-day per-(user, station) cooldown.

import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { type Messaging } from 'firebase-admin/messaging';
import * as logger from 'firebase-functions/logger';

export const NINETY_DAYS_MS = 90 * 86_400_000;
export const SEVEN_DAYS_MS = 7 * 86_400_000;
export const MAX_BASELINE_LOGS = 200;
export const MIN_BASELINE_SAMPLES = 3;
export const DEFAULT_THRESHOLD_PCT = 5;
export const MAX_PLAUSIBLE_PRICE = 100000;

const PROFILE_BATCH_SIZE = 100;
const DROP_EPSILON = 1e-9;

const DEAD_TOKEN_ERROR_CODES = new Set([
    'messaging/registration-token-not-registered',
    'messaging/invalid-registration-token',
]);

export interface PriceDropEvaluation {
    triggered: boolean;
    medianPrice: number | null;
    dropPct: number | null;
}

export interface PriceDropInput {
    logId: string;
    stationId: string;
    loggerUserId: string;
    newPricePerLitre: number;
    currency: string;
    timestampMs: number;
    source?: string;
    nowMs?: number;
}

export type PriceDropSkippedReason =
    | 'import'
    | 'stale'
    | 'invalid'
    | 'insufficient_baseline'
    | 'no_subscribers';

export interface PriceDropResult {
    sent: number;
    /** Number of opted-in subscribers evaluated against the price-drop rule. */
    evaluated: number;
    skippedReason?: PriceDropSkippedReason;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function toMillis(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
        const ms = (value as { toMillis: () => number }).toMillis();
        return Number.isFinite(ms) ? ms : null;
    }
    return null;
}

function extractMessagingErrorCode(reason: unknown): string | undefined {
    if (!reason || typeof reason !== 'object') return undefined;
    const err = reason as { code?: unknown; errorInfo?: { code?: unknown } };
    if (typeof err.code === 'string') return err.code;
    if (typeof err.errorInfo?.code === 'string') return err.errorInfo.code;
    return undefined;
}

async function fetchUserProfiles(
    db: Firestore,
    userIds: string[],
    cache: Map<string, Record<string, unknown> | undefined>,
): Promise<void> {
    const missing = userIds.filter((uid) => !cache.has(uid));
    for (let i = 0; i < missing.length; i += PROFILE_BATCH_SIZE) {
        const chunk = missing.slice(i, i + PROFILE_BATCH_SIZE);
        const refs = chunk.map((uid) => db.collection('userProfiles').doc(uid));
        const snaps = await db.getAll(...refs);
        for (let j = 0; j < chunk.length; j++) {
            const snap = snaps[j];
            cache.set(chunk[j], snap?.exists ? (snap.data() as Record<string, unknown>) : undefined);
        }
    }
}

/**
 * Pure price-drop evaluator: compares `newPricePerLitre` against the median of
 * finite positive `baselinePrices` (requiring at least 3 baseline samples).
 */
export function evaluateStationPriceDrop(
    newPricePerLitre: number,
    baselinePrices: ReadonlyArray<number>,
    thresholdPct: number,
): PriceDropEvaluation {
    if (
        !Number.isFinite(newPricePerLitre) ||
        newPricePerLitre <= 0 ||
        !Number.isFinite(thresholdPct) ||
        thresholdPct < 1 ||
        thresholdPct > 50
    ) {
        return { triggered: false, medianPrice: null, dropPct: null };
    }

    const valid = baselinePrices.filter(
        (p) => typeof p === 'number' && Number.isFinite(p) && p > 0,
    );
    if (valid.length < MIN_BASELINE_SAMPLES) {
        return { triggered: false, medianPrice: null, dropPct: null };
    }

    valid.sort((a, b) => a - b);
    const mid = Math.floor(valid.length / 2);
    const median =
        valid.length % 2 === 1
            ? valid[mid]
            : (valid[mid - 1] + valid[mid]) / 2;

    const rawDropPct = ((median - newPricePerLitre) / median) * 100;
    return {
        triggered: rawDropPct + DROP_EPSILON >= thresholdPct,
        medianPrice: round6(median),
        dropPct: round6(rawDropPct),
    };
}

interface BaselineCandidate {
    userId: string;
    pricePerLitre: number;
    homeCurrency: string;
}

/**
 * Checks whether a newly logged fill-up represents a price drop at its station
 * and sends push notifications to eligible past loggers at that station.
 */
export async function notifyPriceDropSubscribers(
    db: Firestore,
    messaging: Messaging,
    input: PriceDropInput,
): Promise<PriceDropResult> {
    if (input.source === 'import') {
        return { sent: 0, evaluated: 0, skippedReason: 'import' };
    }

    const nowMs = input.nowMs ?? Date.now();
    if (
        !input.stationId ||
        !input.currency ||
        !(input.newPricePerLitre > 0) ||
        !Number.isFinite(input.newPricePerLitre) ||
        input.newPricePerLitre >= MAX_PLAUSIBLE_PRICE ||
        !Number.isFinite(input.timestampMs) ||
        input.timestampMs <= 0 ||
        !Number.isFinite(nowMs)
    ) {
        return { sent: 0, evaluated: 0, skippedReason: 'invalid' };
    }

    if (nowMs - input.timestampMs > SEVEN_DAYS_MS) {
        return { sent: 0, evaluated: 0, skippedReason: 'stale' };
    }

    const baselineSnap = await db
        .collection('fuelLogs')
        .where('stationId', '==', input.stationId)
        .orderBy('timestamp', 'desc')
        .limit(MAX_BASELINE_LOGS)
        .get();

    const minTs = input.timestampMs - NINETY_DAYS_MS;
    const candidates: BaselineCandidate[] = [];
    const missingCurrencyUsers = new Set<string>();

    for (const docSnap of baselineSnap.docs) {
        if (docSnap.id === input.logId) continue;
        const data = docSnap.data() as Record<string, unknown>;
        const docTimestampMs = toMillis(data.timestamp);
        if (docTimestampMs === null || docTimestampMs < minTs || docTimestampMs > input.timestampMs) {
            continue;
        }

        const cost = data.cost;
        const litres = data.fuelAmountLiters;
        if (typeof cost !== 'number' || typeof litres !== 'number') continue;
        if (!(cost > 0) || !(litres > 0)) continue;

        const pricePerLitre = cost / litres;
        if (!Number.isFinite(pricePerLitre) || pricePerLitre <= 0 || pricePerLitre >= MAX_PLAUSIBLE_PRICE) {
            continue;
        }

        const userId = typeof data.userId === 'string' ? data.userId : '';
        const homeCurrency = typeof data.homeCurrency === 'string' ? data.homeCurrency : '';
        if (!homeCurrency && userId) {
            missingCurrencyUsers.add(userId);
        }
        candidates.push({ userId, pricePerLitre, homeCurrency });
    }

    const profileCache = new Map<string, Record<string, unknown> | undefined>();
    if (missingCurrencyUsers.size > 0) {
        await fetchUserProfiles(db, [...missingCurrencyUsers], profileCache);
    }

    const baselinePrices: number[] = [];
    const subscriberSet = new Set<string>();

    for (const candidate of candidates) {
        // Legacy logs may omit `homeCurrency` on the log itself; fall back to the
        // author's profile homeCurrency (default 'EUR') to match stationStats.ts.
        const docCurrency = candidate.homeCurrency
            || (candidate.userId
                ? (profileCache.get(candidate.userId)?.homeCurrency as string | undefined) || 'EUR'
                : '');
        if (docCurrency !== input.currency) continue;

        baselinePrices.push(candidate.pricePerLitre);
        if (candidate.userId && candidate.userId !== input.loggerUserId) {
            subscriberSet.add(candidate.userId);
        }
    }

    if (baselinePrices.length < MIN_BASELINE_SAMPLES) {
        return { sent: 0, evaluated: 0, skippedReason: 'insufficient_baseline' };
    }

    const subscriberIds = [...subscriberSet];
    if (subscriberIds.length === 0) {
        return { sent: 0, evaluated: 0, skippedReason: 'no_subscribers' };
    }

    const [stationSnap] = await Promise.all([
        db.collection('stations').doc(input.stationId).get(),
        fetchUserProfiles(db, subscriberIds, profileCache),
    ]);

    const stationData = stationSnap.exists ? (stationSnap.data() as Record<string, unknown>) : undefined;
    const stationName =
        (typeof stationData?.name === 'string' && stationData.name.trim()) ||
        (typeof stationData?.brand === 'string' && stationData.brand.trim()) ||
        'Fuel station';

    let evaluated = 0;
    let sent = 0;

    for (const uid of subscriberIds) {
        const profile = profileCache.get(uid);
        if (profile?.priceDropAlertsEnabled !== true) continue;

        evaluated += 1;

        const rawThreshold = profile.priceDropThresholdPct;
        const threshold =
            typeof rawThreshold === 'number' &&
            Number.isFinite(rawThreshold) &&
            rawThreshold >= 1 &&
            rawThreshold <= 50
                ? rawThreshold
                : DEFAULT_THRESHOLD_PCT;

        const evaluation = evaluateStationPriceDrop(
            input.newPricePerLitre,
            baselinePrices,
            threshold,
        );
        if (!evaluation.triggered || evaluation.medianPrice === null || evaluation.dropPct === null) {
            continue;
        }

        const tokensSnap = await db.collection('fcmTokens').where('userId', '==', uid).get();
        if (tokensSnap.empty) continue;

        const validTokenDocs = tokensSnap.docs.filter((tokenDoc) => {
            const token = tokenDoc.data()?.token;
            return typeof token === 'string' && token.length > 0;
        });
        if (validTokenDocs.length === 0) continue;

        const alertRef = db.collection('priceDropAlerts').doc(`${uid}_${input.stationId}`);
        const cooldownResult = await db.runTransaction(async (tx) => {
            const alertSnap = await tx.get(alertRef);
            if (alertSnap.exists) {
                const lastNotifiedAtMs = toMillis(alertSnap.data()?.lastNotifiedAt);
                if (lastNotifiedAtMs !== null && nowMs - lastNotifiedAtMs < SEVEN_DAYS_MS) {
                    return { acquired: false as const, previousAlertData: null };
                }
            }
            const previousAlertData = alertSnap.exists
                ? ((alertSnap.data() as Record<string, unknown> | undefined) ?? null)
                : null;
            tx.set(alertRef, {
                userId: uid,
                stationId: input.stationId,
                lastNotifiedAt: Timestamp.fromMillis(nowMs),
                pricePerLitre: input.newPricePerLitre,
                medianPrice: evaluation.medianPrice,
                dropPct: evaluation.dropPct,
                currency: input.currency,
            });
            return { acquired: true as const, previousAlertData };
        });

        if (!cooldownResult.acquired) continue;

        const formattedDrop = Number(evaluation.dropPct.toFixed(1));
        const title = `⛽ Price drop at ${stationName}`;
        const body = `${input.currency} ${input.newPricePerLitre.toFixed(3)}/L — ${formattedDrop}% below the 90-day median (${input.currency} ${evaluation.medianPrice.toFixed(3)}/L)`;

        const sendResults = await Promise.allSettled(
            validTokenDocs.map((tokenDoc) => {
                const token = tokenDoc.data().token as string;
                return messaging.send({
                    token,
                    notification: { title, body },
                    webpush: {
                        notification: {
                            icon: '/icons/icon-192x192.png',
                            badge: '/icons/icon-72x72.png',
                        },
                        fcmOptions: { link: 'https://fuelog.app/stations' },
                    },
                });
            }),
        );

        const deadDeletes: Promise<unknown>[] = [];
        let subscriberSent = 0;
        let otherFailures = 0;

        sendResults.forEach((result, idx) => {
            if (result.status === 'fulfilled') {
                subscriberSent += 1;
                sent += 1;
                return;
            }
            const code = extractMessagingErrorCode(result.reason);
            if (code && DEAD_TOKEN_ERROR_CODES.has(code)) {
                deadDeletes.push(validTokenDocs[idx].ref.delete());
            } else {
                otherFailures += 1;
            }
        });

        if (deadDeletes.length > 0) {
            await Promise.allSettled(deadDeletes);
        }
        if (subscriberSent === 0 && deadDeletes.length === 0) {
            try {
                if (cooldownResult.previousAlertData) {
                    await alertRef.set(cooldownResult.previousAlertData);
                } else {
                    await alertRef.delete();
                }
            } catch (rollbackErr) {
                logger.warn(
                    `Failed to roll back price drop cooldown for userId ${uid} at station ${input.stationId}.`,
                    rollbackErr,
                );
            }
        }
        if (otherFailures > 0) {
            logger.warn(
                `Failed to send ${otherFailures} price drop alert(s) for userId ${uid} at station ${input.stationId}.`,
            );
        }
    }

    return { sent, evaluated };
}
