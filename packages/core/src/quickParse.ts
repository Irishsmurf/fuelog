import { normalizeBrandName } from './insights.js';
import type { FillType, TripPurpose } from './schema.js';
import { KM_PER_MILE } from './units.js';

export interface ParsedQuickFuelEntry {
  cost: number | null;
  currency: string | null;
  fuelAmountLiters: number | null;
  odometerKm: number | null;
  distanceKm: number | null;
  brand: string | null;
  fillType: FillType | null;
  purpose: TripPurpose | null;
  matchedCount: number;
}

export interface QuickParseOptions {
  knownBrands?: ReadonlyArray<string>;
  homeCurrency?: string;
}

const CURRENCY_SYMBOL_MAP: Record<string, string> = {
  '€': 'EUR',
  '£': 'GBP',
  '$': 'USD',
  '¥': 'JPY',
  '₩': 'KRW',
  'zł': 'PLN',
  'fr.': 'CHF',
};

const CURRENCY_CODES_PATTERN = 'EUR|GBP|USD|CHF|SEK|NOK|DKK|PLN|CAD|AUD|JPY|KRW';
const CURRENCY_WORDS_PATTERN = 'euros?|pounds?|quid|dollars?';
const CURRENCY_SYMBOL_PREFIX_PATTERN = String.raw`[€£$¥₩]|zł|Fr\.`;
const CURRENCY_SYMBOL_SUFFIX_PATTERN = String.raw`[€£$¥₩]|(?:zł|Fr\.)(?![\p{L}\p{N}])`;
const NUM_PATTERN = String.raw`-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d+)?`;
const PER_LITRE_SUFFIX_PATTERN = String.raw`(?:\s*\/\s*|\s+per\s+)(?:litres?|liters?|l)\b`;
const TRAILING_CURRENCY_LOOKAHEAD = String.raw`(?!\s*(?:${CURRENCY_SYMBOL_SUFFIX_PATTERN}|(?:${CURRENCY_CODES_PATTERN}|${CURRENCY_WORDS_PATTERN})\b))`;

const ODO_RE = new RegExp(
  String.raw`\b(?:odo(?:meter)?|mileage)\s*(?::|=|at|is)?\s*(${NUM_PATTERN})(?:\s*(km|kms|kilometers?|kilometres?|mi|miles?)\b)?`,
  'gi',
);

// Mask efficiency ratios like "6.8 l/100km" before fuel/distance matching so neither "6.8 l" nor "100km" leaks.
const EFFICIENCY_RE = new RegExp(
  String.raw`(?:${NUM_PATTERN})\s*(?:litres?|liters?|l)\s*\/\s*100(?:\s*(?:kms?|kilometers?|kilometres?))?(?=$|[\s,.;:!?)\]\-/])`,
  'gi',
);

// Mask km/L or mi/L efficiency ratios before fuel/distance matching.
const KM_PER_L_RE = new RegExp(
  String.raw`(?:${NUM_PATTERN})\s*(?:kms?|kilometers?|kilometres?|mi|miles?)\s*\/\s*(?:litres?|liters?|l)\b`,
  'gi',
);

// Mask unit-price phrases (€1.69/L, 1.69€/L, 1.69 euro per litre, etc.) before fuel/cost/distance matching.
const UNIT_PRICE_PREFIX_RE = new RegExp(
  String.raw`(?:(${CURRENCY_SYMBOL_PREFIX_PATTERN})|\b(${CURRENCY_CODES_PATTERN}|${CURRENCY_WORDS_PATTERN})\b(?:\s*(?::|=))?)\s*(?:${NUM_PATTERN})${PER_LITRE_SUFFIX_PATTERN}`,
  'giu',
);

const UNIT_PRICE_SUFFIX_RE = new RegExp(
  String.raw`(?:${NUM_PATTERN})\s*(?:${CURRENCY_SYMBOL_SUFFIX_PATTERN}|(?:${CURRENCY_CODES_PATTERN}|${CURRENCY_WORDS_PATTERN})\b)${PER_LITRE_SUFFIX_PATTERN}`,
  'giu',
);

const FUEL_RE = new RegExp(
  String.raw`(${NUM_PATTERN})\s*(?:litres?|liters?|l)\b(?!\s*\/\s*100)`,
  'gi',
);

const DIST_EXPLICIT_RE = new RegExp(
  String.raw`\b(?:dist(?:ance)?|drove|trip)\s*(?::|=)?\s*(${NUM_PATTERN})(?:\s*(km|kms|kilometers?|kilometres?|mi|miles?)\b|(?![\p{L}\p{N}]|[.,]\d)${TRAILING_CURRENCY_LOOKAHEAD})`,
  'giu',
);

const DIST_STANDALONE_RE = new RegExp(
  String.raw`(${NUM_PATTERN})\s*(km|kms|kilometers?|kilometres?|mi|miles?)\b(?!\s*\/\s*(?:litres?|liters?|l)\b)`,
  'gi',
);

const COST_PREFIX_RE = new RegExp(
  String.raw`(?:(${CURRENCY_SYMBOL_PREFIX_PATTERN})|\b(${CURRENCY_CODES_PATTERN})\b(?:\s*(?::|=))?)\s*(${NUM_PATTERN})(?![\p{L}\p{N}]|[.,]\d)(?!\s*(?:kms?|kilometers?|kilometres?|mi|miles?|litres?|liters?|l)\b)`,
  'giu',
);

const COST_SUFFIX_RE = new RegExp(
  String.raw`(${NUM_PATTERN})\s*(?:(${CURRENCY_SYMBOL_SUFFIX_PATTERN})|(?:(${CURRENCY_CODES_PATTERN}|${CURRENCY_WORDS_PATTERN})\b))`,
  'giu',
);

const COST_VERB_RE = new RegExp(
  String.raw`\b(?:spent|paid|cost|total)\s*(?::|=)?\s*(${NUM_PATTERN})(?![\p{L}\p{N}]|[.,]\d)`,
  'giu',
);

const PARTIAL_FILL_RE = /\b(?:partial|top[- ]?up)\b/gi;
const FULL_FILL_RE = /\b(?:full\s*(?:tank|fill)?|brim)\b/gi;

const BUSINESS_PURPOSE_RE = /\b(?:business|work|client)\b/gi;
const COMMUTE_PURPOSE_RE = /\b(?:commute|commuting)\b/gi;
const PERSONAL_PURPOSE_RE = /\b(?:personal|private)\b/gi;

const TWO_CHAR_BRAND_STOPWORDS = new Set([
  'at', 'in', 'on', 'to', 'by', 'of', 'or', 'as', 'is', 'it', 'if',
  'an', 'no', 'so', 'up', 'go', 'do', 'my', 'we', 'he', 'me', 'us',
  'km', 'mi',
]);

const COST_VERB_BRAND_STOPWORDS = new Set(['total', 'cost', 'paid', 'spent']);

const BRAND_FALLBACK_RE = /(?:(?<![\p{L}\p{N}])@[ \t]*|\bat[ \t]+)([A-Za-z0-9\p{L}][A-Za-z0-9\p{L}&' .-]{0,40})/giu;
const BRAND_STOP_KEYWORD_SPLIT_RE =
  /\s+(?:for|odo|odometer|mileage|dist|distance|spent|paid|cost|total|partial|top[- ]?up|full(?:\s+(?:tank|fill))?|brim|business|work|client|commute|commuting|personal|private)\b/i;
const BRAND_TRAILING_NUM_UNIT_RE = new RegExp(
  String.raw`\s+${NUM_PATTERN}\s*(?:litres?|liters?|l|kms?|kilometers?|kilometres?|mi|miles?|€|£|\$|¥|₩|zł|Fr\.|${CURRENCY_CODES_PATTERN}|${CURRENCY_WORDS_PATTERN})\s*$`,
  'iu',
);
const BRAND_TRAILING_STOPWORDS_RE =
  /\s+(?:for|at|with|and|on|in|odo|odometer|mileage|dist|distance|spent|paid|cost|total|partial|full|business|work|client|commute|commuting|personal|private)$/i;
const BRAND_ONLY_STOPWORD_RE =
  /^(?:for|at|with|and|on|in|odo|odometer|mileage|dist|distance|spent|paid|cost|total|partial|top[- ]?up|full|brim|business|work|client|commute|commuting|personal|private|\d+(?:[.,]\d+)?)$/i;

function emptyParsedEntry(): ParsedQuickFuelEntry {
  return {
    cost: null,
    currency: null,
    fuelAmountLiters: null,
    odometerKm: null,
    distanceKm: null,
    brand: null,
    fillType: null,
    purpose: null,
    matchedCount: 0,
  };
}

/**
 * Normalizes integer/decimal numbers across dot decimals (`34.2`), European comma
 * decimals (`34,2`, `58,50`), and comma thousand separators (`84,210`, `1,234.56`).
 */
function parseNormalizedNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  let normalized: string;

  if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(unsigned)) {
    normalized = unsigned.replace(/,/g, '');
  } else if (/^[1-9]\d{0,2}(?:,\d{3})+\.\d+$/.test(unsigned)) {
    normalized = unsigned.replace(/,/g, '');
  } else if (/^\d+,\d{1,2}$/.test(unsigned)) {
    normalized = unsigned.replace(',', '.');
  } else if (/^\d+,\d{3,}$/.test(unsigned)) {
    normalized = unsigned.replace(',', '.');
  } else if (/^\d+(?:\.\d+)?$/.test(unsigned)) {
    normalized = unsigned;
  } else {
    return null;
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  return negative ? -parsed : parsed;
}

function hasValidLeftBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  return !/[\p{L}\p{N}.,]/u.test(text[index - 1]);
}

function isMilesUnit(unit: string | undefined): boolean {
  return typeof unit === 'string' && /^mi(?:les?)?$/i.test(unit.trim());
}

function resolveCurrencyToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed in CURRENCY_SYMBOL_MAP) return CURRENCY_SYMBOL_MAP[trimmed];
  const lower = trimmed.toLowerCase();
  if (lower in CURRENCY_SYMBOL_MAP) return CURRENCY_SYMBOL_MAP[lower];
  if (lower === 'euro' || lower === 'euros') return 'EUR';
  if (lower === 'pound' || lower === 'pounds' || lower === 'quid') return 'GBP';
  if (lower === 'dollar' || lower === 'dollars') return 'USD';
  const upper = trimmed.toUpperCase();
  if (/^(?:EUR|GBP|USD|CHF|SEK|NOK|DKK|PLN|CAD|AUD|JPY|KRW)$/.test(upper)) {
    return upper;
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskRange(text: string, start: number, length: number, fillChar: string): string {
  return text.slice(0, start) + fillChar.repeat(length) + text.slice(start + length);
}

function matchKnownBrand(
  cleanedText: string,
  knownBrands?: ReadonlyArray<string>,
): string | null {
  if (!knownBrands || knownBrands.length === 0) return null;
  const normalizedText = normalizeBrandName(cleanedText);
  if (!normalizedText) return null;

  const candidates = knownBrands
    .map((label) => (typeof label === 'string' ? label.trim() : ''))
    .filter((label) => label.length > 0)
    .map((label) => ({ label, normalized: normalizeBrandName(label) }))
    .filter(
      ({ normalized }) =>
        normalized.length >= 2 &&
        normalized !== 'unknown' &&
        !(normalized.length === 2 && TWO_CHAR_BRAND_STOPWORDS.has(normalized)),
    )
    .sort(
      (a, b) =>
        b.normalized.length - a.normalized.length ||
        b.label.length - a.label.length,
    );

  for (const { label, normalized } of candidates) {
    const pattern = new RegExp(`(?:^| )${escapeRegExp(normalized)}(?= |$)`);
    if (pattern.test(normalizedText)) {
      return label;
    }
  }
  return null;
}

function hasPrecedingStationPreposition(brandSource: string, brand: string): boolean {
  const normalized = normalizeBrandName(brand);
  if (!normalized) return false;
  const pattern = new RegExp(
    String.raw`(?:(?<![\p{L}\p{N}])@[ \t]*|\b(?:at|from)[ \t]+)${escapeRegExp(normalized)}(?![\p{L}\p{N}])`,
    'iu',
  );
  return pattern.test(brandSource);
}

function cleanFallbackBrand(raw: string): string | null {
  let cleaned = raw.trim();
  const keywordSplit = BRAND_STOP_KEYWORD_SPLIT_RE.exec(cleaned);
  if (keywordSplit) {
    cleaned = cleaned.slice(0, keywordSplit.index);
  }

  let prev: string;
  do {
    prev = cleaned;
    cleaned = cleaned
      .replace(/^[\s.,;:!?\-&']+/, '')
      .replace(/[\s.,;:!?\-&']+$/, '')
      .replace(BRAND_TRAILING_NUM_UNIT_RE, '')
      .replace(BRAND_TRAILING_STOPWORDS_RE, '')
      .trim();
  } while (cleaned !== prev);

  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 2 || BRAND_ONLY_STOPWORD_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function matchFallbackBrand(brandSource: string): string | null {
  BRAND_FALLBACK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BRAND_FALLBACK_RE.exec(brandSource)) !== null) {
    const cleaned = cleanFallbackBrand(match[1]);
    if (cleaned) return cleaned;
  }
  return null;
}

/**
 * Parses a natural-language or voice-dictated fuel log phrase into structured fields.
 * Uses sequential span masking so numbers (odometer, litres, distance, cost) do not double-match.
 */
export function parseQuickFuelText(
  input: string,
  options?: QuickParseOptions,
): ParsedQuickFuelEntry {
  if (typeof input !== 'string' || input.trim() === '') {
    return emptyParsedEntry();
  }

  const source = input.normalize('NFC');
  let working = source;
  let brandSource = source;
  const consumeSpan = (start: number, length: number): void => {
    working = maskRange(working, start, length, ' ');
    brandSource = maskRange(brandSource, start, length, '\n');
  };

  let odometerKm: number | null = null;
  let fuelAmountLiters: number | null = null;
  let distanceKm: number | null = null;
  let cost: number | null = null;
  let currency: string | null = null;
  let fillType: FillType | null = null;
  let purpose: TripPurpose | null = null;

  // 1. Odometer (allow >= 0)
  ODO_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ODO_RE.exec(working)) !== null) {
    const val = parseNormalizedNumber(match[1]);
    if (val === null) continue;
    consumeSpan(match.index, match[0].length);
    if (val >= 0) {
      odometerKm = isMilesUnit(match[2]) ? val * KM_PER_MILE : val;
      break;
    }
  }

  // Mask L/100km ratios, km/L ratios, and unit prices before scanning fuel, cost, or distance.
  EFFICIENCY_RE.lastIndex = 0;
  while ((match = EFFICIENCY_RE.exec(working)) !== null) {
    if (!hasValidLeftBoundary(working, match.index)) continue;
    consumeSpan(match.index, match[0].length);
  }

  KM_PER_L_RE.lastIndex = 0;
  while ((match = KM_PER_L_RE.exec(working)) !== null) {
    if (!hasValidLeftBoundary(working, match.index)) continue;
    consumeSpan(match.index, match[0].length);
  }

  UNIT_PRICE_PREFIX_RE.lastIndex = 0;
  while ((match = UNIT_PRICE_PREFIX_RE.exec(working)) !== null) {
    if (!hasValidLeftBoundary(working, match.index)) continue;
    if (match[2] && /\d\s+$/.test(working.slice(0, match.index))) continue;
    consumeSpan(match.index, match[0].length);
  }

  UNIT_PRICE_SUFFIX_RE.lastIndex = 0;
  while ((match = UNIT_PRICE_SUFFIX_RE.exec(working)) !== null) {
    if (!hasValidLeftBoundary(working, match.index)) continue;
    consumeSpan(match.index, match[0].length);
  }

  // 2. Fuel volume in litres (> 0)
  FUEL_RE.lastIndex = 0;
  while ((match = FUEL_RE.exec(working)) !== null) {
    if (!hasValidLeftBoundary(working, match.index)) continue;
    const val = parseNormalizedNumber(match[1]);
    if (val === null) continue;
    consumeSpan(match.index, match[0].length);
    if (val > 0) {
      fuelAmountLiters = val;
      break;
    }
  }

  // 3. Explicit-currency cost (> 0) before distance so "trip 50€" / "drove 50 euros" don't hijack distanceKm.
  COST_PREFIX_RE.lastIndex = 0;
  while ((match = COST_PREFIX_RE.exec(working)) !== null) {
    const precededByUnaryMinus =
      match.index > 0 &&
      working[match.index - 1] === '-' &&
      (match.index === 1 || !/[\p{L}\p{N}]/u.test(working[match.index - 2]));
    if (precededByUnaryMinus) {
      consumeSpan(match.index - 1, match[0].length + 1);
      continue;
    }
    if (match[1] && !hasValidLeftBoundary(working, match.index)) continue;
    const val = parseNormalizedNumber(match[3]);
    const resolvedCurrency = resolveCurrencyToken(match[1] ?? match[2] ?? '');
    if (val === null || !resolvedCurrency) continue;
    consumeSpan(match.index, match[0].length);
    if (val > 0) {
      cost = val;
      currency = resolvedCurrency;
      break;
    }
  }

  if (cost === null) {
    COST_SUFFIX_RE.lastIndex = 0;
    while ((match = COST_SUFFIX_RE.exec(working)) !== null) {
      if (!hasValidLeftBoundary(working, match.index)) continue;
      const val = parseNormalizedNumber(match[1]);
      const resolvedCurrency = resolveCurrencyToken(match[2] ?? match[3] ?? '');
      if (val === null || !resolvedCurrency) continue;
      consumeSpan(match.index, match[0].length);
      if (val > 0) {
        cost = val;
        currency = resolvedCurrency;
        break;
      }
    }
  }

  // 4. Distance (> 0): explicit keyword form first, then standalone distance + unit
  DIST_EXPLICIT_RE.lastIndex = 0;
  while ((match = DIST_EXPLICIT_RE.exec(working)) !== null) {
    const val = parseNormalizedNumber(match[1]);
    if (val === null) continue;
    consumeSpan(match.index, match[0].length);
    if (val > 0) {
      distanceKm = isMilesUnit(match[2]) ? val * KM_PER_MILE : val;
      break;
    }
  }

  if (distanceKm === null) {
    DIST_STANDALONE_RE.lastIndex = 0;
    while ((match = DIST_STANDALONE_RE.exec(working)) !== null) {
      if (!hasValidLeftBoundary(working, match.index)) continue;
      const val = parseNormalizedNumber(match[1]);
      if (val === null) continue;
      consumeSpan(match.index, match[0].length);
      if (val > 0) {
        distanceKm = isMilesUnit(match[2]) ? val * KM_PER_MILE : val;
        break;
      }
    }
  }

  // 4b. Currency-less verb-prefixed cost (> 0) after distance so "drove 200 spent 50" resolves cleanly.
  if (cost === null) {
    COST_VERB_RE.lastIndex = 0;
    while ((match = COST_VERB_RE.exec(working)) !== null) {
      const val = parseNormalizedNumber(match[1]);
      if (val === null) continue;
      consumeSpan(match.index, match[0].length);
      if (val > 0) {
        cost = val;
        break;
      }
    }
  }

  // 5. Fill type
  PARTIAL_FILL_RE.lastIndex = 0;
  const partialMatch = PARTIAL_FILL_RE.exec(working);
  if (partialMatch) {
    fillType = 'partial';
    consumeSpan(partialMatch.index, partialMatch[0].length);
  } else {
    FULL_FILL_RE.lastIndex = 0;
    const fullMatch = FULL_FILL_RE.exec(working);
    if (fullMatch) {
      fillType = 'full';
      consumeSpan(fullMatch.index, fullMatch[0].length);
    }
  }

  // 6. Trip purpose
  BUSINESS_PURPOSE_RE.lastIndex = 0;
  const businessMatch = BUSINESS_PURPOSE_RE.exec(working);
  if (businessMatch) {
    purpose = 'business';
    consumeSpan(businessMatch.index, businessMatch[0].length);
  } else {
    COMMUTE_PURPOSE_RE.lastIndex = 0;
    const commuteMatch = COMMUTE_PURPOSE_RE.exec(working);
    if (commuteMatch) {
      purpose = 'commute';
      consumeSpan(commuteMatch.index, commuteMatch[0].length);
    } else {
      PERSONAL_PURPOSE_RE.lastIndex = 0;
      const personalMatch = PERSONAL_PURPOSE_RE.exec(working);
      if (personalMatch) {
        purpose = 'personal';
        consumeSpan(personalMatch.index, personalMatch[0].length);
      }
    }
  }

  // 7. Brand: knownBrands normalized boundary match first, then "@ / at <brand>" fallback
  const knownBrand = matchKnownBrand(working, options?.knownBrands);
  const fallbackBrand = matchFallbackBrand(brandSource);
  let brand: string | null;
  if (
    knownBrand !== null &&
    COST_VERB_BRAND_STOPWORDS.has(normalizeBrandName(knownBrand)) &&
    !hasPrecedingStationPreposition(brandSource, knownBrand) &&
    fallbackBrand !== null
  ) {
    brand = fallbackBrand;
  } else {
    brand = knownBrand ?? fallbackBrand;
  }

  const matchedCount = [
    cost,
    currency,
    fuelAmountLiters,
    odometerKm,
    distanceKm,
    brand,
    fillType,
    purpose,
  ].filter((value) => value !== null).length;

  return {
    cost,
    currency,
    fuelAmountLiters,
    odometerKm,
    distanceKm,
    brand,
    fillType,
    purpose,
    matchedCount,
  };
}
