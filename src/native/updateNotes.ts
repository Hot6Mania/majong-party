/**
 * Multi-version release notes aggregator & bump-tier prioritizer
 * (ported faithfully from paipu-review's `src/native/updateNotes.ts`).
 */

export interface NativeUpdateReleaseEntry {
  version: string;
  notes: string;
  publishedAt?: string;
}

export type UpdateBumpTier = 'major' | 'minor' | 'patch';

export interface PrioritizedReleaseItem {
  version: string;
  tier: UpdateBumpTier;
  isLatest: boolean;
  lines: string[];
  publishedAt?: string;
}

export interface UpdateNotesSource {
  currentVersion: string;
  latestVersion: string;
  releaseNotes?: string;
  releases?: NativeUpdateReleaseEntry[];
}

export function normalizeVersionString(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^(?:desktop|win|mac|linux)-v/i, '')
    .replace(/^v/i, '');
}

export function parseSemverTuple(raw: string): [number, number, number] {
  const clean = normalizeVersionString(raw).split(/[-+]/)[0] || '';
  const parts = clean.split('.').map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function compareSemver(a: string, b: string): number {
  const va = parseSemverTuple(a);
  const vb = parseSemverTuple(b);
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return va[i] - vb[i];
  }
  return 0;
}

export function cleanReleaseNoteLines(raw: string): string[] {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^\*{0,2}\s*full changelog\s*\*{0,2}\s*:/i.test(line)) return false;
      return true;
    });
  if (lines.length === 1 && /^#+\s*what'?s changed$/i.test(lines[0])) {
    return [];
  }
  const filtered = lines.filter((line) => !/^#+\s*what'?s changed$/i.test(line));
  return filtered.map((line) => line.replace(/^[-*•]\s+/, '').trim()).filter(Boolean);
}

const TIER_RANK: Record<UpdateBumpTier, number> = {
  major: 3,
  minor: 2,
  patch: 1,
};

/**
 * Collects all releases between currentVersion (exclusive) and latestVersion (inclusive),
 * classifies each step as major / minor / patch against the previous release in ascending order,
 * and sorts them by bump importance first (major > minor > patch) and then newest version first.
 */
export function buildPrioritizedUpdateNotes(source: UpdateNotesSource): PrioritizedReleaseItem[] {
  const current = normalizeVersionString(source.currentVersion || '0.0.0');
  const latest = normalizeVersionString(source.latestVersion || current);

  const byVersion = new Map<string, { version: string; lines: string[]; publishedAt?: string }>();

  const rawReleases = Array.isArray(source.releases) ? source.releases : [];
  for (const rel of rawReleases) {
    const ver = normalizeVersionString(rel?.version || '');
    if (!ver) continue;
    if (compareSemver(ver, current) <= 0) continue;
    if (latest && compareSemver(ver, latest) > 0) continue;

    const lines = cleanReleaseNoteLines(rel.notes || '');
    const existing = byVersion.get(ver);
    if (!existing || (existing.lines.length === 0 && lines.length > 0)) {
      byVersion.set(ver, {
        version: ver,
        lines,
        publishedAt: rel.publishedAt || existing?.publishedAt,
      });
    }
  }

  const latestLines = cleanReleaseNoteLines(source.releaseNotes || '');
  if (latest && compareSemver(latest, current) > 0) {
    const existingLatest = byVersion.get(latest);
    if (!existingLatest) {
      if (byVersion.size === 0 || latestLines.length > 0) {
        byVersion.set(latest, { version: latest, lines: latestLines });
      }
    } else if (existingLatest.lines.length === 0 && latestLines.length > 0) {
      existingLatest.lines = latestLines;
    }
  }

  const ascending = Array.from(byVersion.values()).sort((a, b) =>
    compareSemver(a.version, b.version),
  );

  let prevTuple = parseSemverTuple(current);
  const classified: PrioritizedReleaseItem[] = ascending.map((entry) => {
    const curTuple = parseSemverTuple(entry.version);
    let tier: UpdateBumpTier = 'patch';
    if (curTuple[0] > prevTuple[0]) {
      tier = 'major';
    } else if (curTuple[1] > prevTuple[1]) {
      tier = 'minor';
    }
    prevTuple = curTuple;
    return {
      version: entry.version,
      tier,
      isLatest: compareSemver(entry.version, latest) === 0,
      lines: entry.lines,
      publishedAt: entry.publishedAt,
    };
  });

  const withNotes = classified.filter((item) => item.lines.length > 0);
  const target = withNotes.length > 0 ? withNotes : classified;

  return [...target].sort((a, b) => {
    const rankDiff = TIER_RANK[b.tier] - TIER_RANK[a.tier];
    if (rankDiff !== 0) return rankDiff;
    return compareSemver(b.version, a.version);
  });
}
