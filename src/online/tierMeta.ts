/**
 * Shared Online Tier & Rating Ladder Metadata for 작연(雀宴 · Mahjong Party).
 * Imported by BOTH frontend UI and OCI authoritative server so tier names,
 * thresholds, and demotion hysteresis are 100% identical everywhere.
 */

export type TierCode =
  | 'bronze_3'
  | 'bronze_2'
  | 'bronze_1'
  | 'silver_3'
  | 'silver_2'
  | 'silver_1'
  | 'gold_3'
  | 'gold_2'
  | 'gold_1'
  | 'platinum_3'
  | 'platinum_2'
  | 'platinum_1'
  | 'diamond_3'
  | 'diamond_2'
  | 'diamond_1'
  | 'master'
  | 'grandmaster';

export interface TierDefinition {
  code: TierCode;
  index: number;
  group: 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'master' | 'grandmaster';
  labelKo: string;
  shortKo: string;
  kanji: string;
  stars: number; // 1..3 for division tiers, 4 for master, 5 for grandmaster
  minRating: number;
  demoteBelow: number; // 25R~40R hysteresis shield
  color: string;
  accentColor: string;
}

export const CURRENT_SEASON = {
  id: 'S0',
  number: 0,
  labelKo: '시즌 0',
  subLabelKo: '프리시즌',
  fullLabelKo: '시즌 0 · 프리시즌',
} as const;

export const INITIAL_RATING = 1500;
export const INITIAL_TIER_CODE: TierCode = 'silver_2';
export const AI_FILL_RATING_CAP = 2000; // Platinum III threshold: AI-filled matches cannot push rating above 2000R

export const TIER_LADDER: readonly TierDefinition[] = [
  { code: 'bronze_3', index: 0, group: 'bronze', labelKo: '브론즈 III', shortKo: '브론즈3', kanji: '銅', stars: 1, minRating: 0, demoteBelow: -9999, color: '#b45309', accentColor: '#f59e0b' },
  { code: 'bronze_2', index: 1, group: 'bronze', labelKo: '브론즈 II', shortKo: '브론즈2', kanji: '銅', stars: 2, minRating: 1200, demoteBelow: 1175, color: '#b45309', accentColor: '#f59e0b' },
  { code: 'bronze_1', index: 2, group: 'bronze', labelKo: '브론즈 I', shortKo: '브론즈1', kanji: '銅', stars: 3, minRating: 1300, demoteBelow: 1275, color: '#c2410c', accentColor: '#fb923c' },

  { code: 'silver_3', index: 3, group: 'silver', labelKo: '실버 III', shortKo: '실버3', kanji: '銀', stars: 1, minRating: 1400, demoteBelow: 1375, color: '#64748b', accentColor: '#cbd5e1' },
  { code: 'silver_2', index: 4, group: 'silver', labelKo: '실버 II', shortKo: '실버2', kanji: '銀', stars: 2, minRating: 1500, demoteBelow: 1475, color: '#64748b', accentColor: '#e2e8f0' },
  { code: 'silver_1', index: 5, group: 'silver', labelKo: '실버 I', shortKo: '실버1', kanji: '銀', stars: 3, minRating: 1600, demoteBelow: 1575, color: '#475569', accentColor: '#f1f5f9' },

  { code: 'gold_3', index: 6, group: 'gold', labelKo: '골드 III', shortKo: '골드3', kanji: '金', stars: 1, minRating: 1700, demoteBelow: 1675, color: '#ca8a04', accentColor: '#fde047' },
  { code: 'gold_2', index: 7, group: 'gold', labelKo: '골드 II', shortKo: '골드2', kanji: '金', stars: 2, minRating: 1800, demoteBelow: 1775, color: '#ca8a04', accentColor: '#fef08a' },
  { code: 'gold_1', index: 8, group: 'gold', labelKo: '골드 I', shortKo: '골드1', kanji: '金', stars: 3, minRating: 1900, demoteBelow: 1875, color: '#eab308', accentColor: '#fef9c3' },

  { code: 'platinum_3', index: 9, group: 'platinum', labelKo: '플래티넘 III', shortKo: '플래3', kanji: '玉', stars: 1, minRating: 2000, demoteBelow: 1975, color: '#0891b2', accentColor: '#67e8f9' },
  { code: 'platinum_2', index: 10, group: 'platinum', labelKo: '플래티넘 II', shortKo: '플래2', kanji: '玉', stars: 2, minRating: 2100, demoteBelow: 2075, color: '#06b6d4', accentColor: '#a5f3fc' },
  { code: 'platinum_1', index: 11, group: 'platinum', labelKo: '플래티넘 I', shortKo: '플래1', kanji: '玉', stars: 3, minRating: 2200, demoteBelow: 2175, color: '#0e7490', accentColor: '#cffafe' },

  { code: 'diamond_3', index: 12, group: 'diamond', labelKo: '다이아 III', shortKo: '다이아3', kanji: '豪', stars: 1, minRating: 2300, demoteBelow: 2275, color: '#4f46e5', accentColor: '#a5b4fc' },
  { code: 'diamond_2', index: 13, group: 'diamond', labelKo: '다이아 II', shortKo: '다이아2', kanji: '豪', stars: 2, minRating: 2400, demoteBelow: 2375, color: '#6366f1', accentColor: '#c7d2fe' },
  { code: 'diamond_1', index: 14, group: 'diamond', labelKo: '다이아 I', shortKo: '다이아1', kanji: '豪', stars: 3, minRating: 2500, demoteBelow: 2475, color: '#4338ca', accentColor: '#e0e7ff' },

  { code: 'master', index: 15, group: 'master', labelKo: '마스터', shortKo: '마스터', kanji: '傑', stars: 4, minRating: 2600, demoteBelow: 2575, color: '#9333ea', accentColor: '#e9d5ff' },
  { code: 'grandmaster', index: 16, group: 'grandmaster', labelKo: '연주 (宴主)', shortKo: '연주', kanji: '宴', stars: 5, minRating: 2800, demoteBelow: 2760, color: '#dc2626', accentColor: '#fde047' },
] as const;

export const TIER_MAP = new Map<TierCode, TierDefinition>(
  TIER_LADDER.map((t) => [t.code, t]),
);

export function getTierByCode(code: string | undefined | null): TierDefinition {
  if (code && TIER_MAP.has(code as TierCode)) {
    return TIER_MAP.get(code as TierCode)!;
  }
  return TIER_MAP.get(INITIAL_TIER_CODE)!;
}

/** Pure rating -> tier lookup without hysteresis (for initial placement or display fallback). */
export function tierForRatingRaw(rating: number): TierDefinition {
  let matched = TIER_LADDER[0];
  for (const t of TIER_LADDER) {
    if (rating >= t.minRating) matched = t;
    else break;
  }
  return matched;
}

/**
 * Compute updated tier applying 25R (40R for Grandmaster) demotion hysteresis shield.
 * - Promotes immediately when `newRating >= nextTier.minRating`.
 * - Demotes only when `newRating < currentTier.demoteBelow`.
 */
export function resolveNextTier(currentTierCode: string | undefined | null, newRating: number): TierDefinition {
  const cur = getTierByCode(currentTierCode);
  // Check promotion (can jump multiple tiers if big swing)
  let nextIdx = cur.index;
  while (nextIdx + 1 < TIER_LADDER.length && newRating >= TIER_LADDER[nextIdx + 1].minRating) {
    nextIdx++;
  }
  if (nextIdx > cur.index) {
    return TIER_LADDER[nextIdx];
  }
  // Check demotion with hysteresis
  while (nextIdx > 0 && newRating < TIER_LADDER[nextIdx].demoteBelow) {
    nextIdx--;
  }
  return TIER_LADDER[nextIdx];
}

export function computeTierProgress(rating: number, tierCode?: string | null): {
  tier: TierDefinition;
  nextTier: TierDefinition | null;
  progressPct: number;
  pointsToNext: number;
} {
  const tier = tierCode ? getTierByCode(tierCode) : tierForRatingRaw(rating);
  const nextTier = tier.index + 1 < TIER_LADDER.length ? TIER_LADDER[tier.index + 1] : null;
  if (!nextTier) {
    return { tier, nextTier: null, progressPct: 100, pointsToNext: 0 };
  }
  const floor = tier.index === 0 ? 1000 : tier.minRating;
  const span = Math.max(1, nextTier.minRating - floor);
  const pct = Math.max(0, Math.min(100, Math.round(((rating - floor) / span) * 100)));
  return {
    tier,
    nextTier,
    progressPct: pct,
    pointsToNext: Math.max(0, nextTier.minRating - rating),
  };
}

/** Crisp inline SVG tier emblem with engraved Roman numeral division plaque (`III`, `II`, `I`) */
export function renderTierEmblemSvg(tierCode: string | undefined | null, size = 44): string {
  const t = getTierByCode(tierCode);
  const romanLabel =
    t.code.endsWith('_3') ? 'III' : t.code.endsWith('_2') ? 'II' : t.code.endsWith('_1') ? 'I' : '';

  const bottomBadgeHtml = romanLabel
    ? `<rect x="17" y="45" width="30" height="14" rx="4.5" fill="#0b1220" stroke="${t.accentColor}" stroke-width="1.4"/>
       <text x="32" y="55.4" text-anchor="middle" fill="${t.accentColor}" font-size="10.5" font-weight="900" letter-spacing="0.6" font-family="'Noto Serif KR', Georgia, serif">${romanLabel}</text>`
    : t.code === 'grandmaster'
      ? `<rect x="19" y="45" width="26" height="14.5" rx="4.5" fill="#2b0909" stroke="${t.accentColor}" stroke-width="1.5"/>
         <text x="32" y="55.8" text-anchor="middle" fill="${t.accentColor}" font-size="10.5" font-weight="900" font-family="'Noto Serif KR', 'Malgun Gothic', serif">主</text>`
      : `<polygon points="32,45.5 38.5,52.5 32,59.5 25.5,52.5" fill="#170d2e" stroke="${t.accentColor}" stroke-width="1.4"/>
         <polygon points="32,49 35,52.5 32,56 29,52.5" fill="${t.accentColor}"/>`;

  return `<svg class="mp-tier-emblem" width="${size}" height="${size}" viewBox="0 0 64 64" aria-label="${t.labelKo}">
    <defs>
      <linearGradient id="tg-${t.code}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${t.accentColor}"/>
        <stop offset="55%" stop-color="${t.color}"/>
        <stop offset="100%" stop-color="#0f172a"/>
      </linearGradient>
    </defs>
    <polygon points="32,3 56,15 56,41 32,57 8,41 8,15" fill="url(#tg-${t.code})" stroke="${t.accentColor}" stroke-width="2.4" stroke-linejoin="round"/>
    <polygon points="32,9 50,19 50,38 32,50 14,38 14,19" fill="rgba(10,15,28,0.48)" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
    <text x="32" y="35" text-anchor="middle" fill="#ffffff" font-size="21" font-weight="900" font-family="'Noto Serif KR', 'Malgun Gothic', serif">${t.kanji}</text>
    ${bottomBadgeHtml}
  </svg>`;
}
