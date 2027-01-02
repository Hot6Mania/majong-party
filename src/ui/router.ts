/**
 * Clean History API SPA Router for 작연 (雀宴 · Mahjong Party)
 * (matching paipu-review's per-tab `/play`, `/models`, `/history`, `/paipu`, `/yaku` URL convention).
 */

export type AppRouteTab = 'play' | 'online' | 'models' | 'arena' | 'studio' | 'history' | 'paipu' | 'settings';

export interface ParsedAppRoute {
  tab: AppRouteTab;
  matchId?: string;
  shareId?: string;
  onlineRoomCode?: string;
  onlinePaipuId?: string;
  openYakuModal?: boolean;
  isExplicitPath: boolean;
}

export const ROUTE_TITLES: Record<AppRouteTab | 'yaku', string> = {
  play: 'AI 대국 · 작연',
  online: '작연 · 국표마작 온라인 대전',
  models: '모델 보관함 · 작연',
  arena: 'AI 실측 벤치마크 · 작연',
  studio: '국면 분석 · 작연',
  history: '대국 기록 · 작연',
  paipu: '패보 복기 · 작연',
  settings: '설정 · 작연',
  yaku: '역 도감 · 작연',
};

export function pathForRoute(tab: AppRouteTab, matchId?: string): string {
  if (tab === 'online') return '/online';
  if (tab === 'models') return '/models';
  if (tab === 'arena') return '/arena';
  if (tab === 'studio') return '/studio';
  if (tab === 'history') return '/history';
  if (tab === 'settings') return '/settings';
  if (tab === 'paipu') {
    const safeId = matchId ? encodeURIComponent(matchId.trim()) : '';
    return safeId ? `/paipu/${safeId}` : '/paipu';
  }
  return '/play';
}

export function resolveRouteFromPath(pathname: string, search = ''): ParsedAppRoute {
  const norm = String(pathname || '/')
    .replace(/\/+$/, '')
    .toLowerCase();

  // Legacy query-param shortcuts (`/?tab=models`, `/?tab=history`, `/?tab=play`, `/?tab=online`)
  if (!norm || norm === '/index.html') {
    try {
      const urlTab = new URLSearchParams(search).get('tab');
      if (urlTab === 'models' || urlTab === 'arena' || urlTab === 'studio' || urlTab === 'history' || urlTab === 'play' || urlTab === 'online') {
        return { tab: urlTab, isExplicitPath: true };
      }
    } catch {
      // ignore
    }
    return { tab: 'online', isExplicitPath: false };
  }

  if (norm === '/play') return { tab: 'play', isExplicitPath: true };
  if (norm === '/online') return { tab: 'online', isExplicitPath: true };
  if (norm.startsWith('/online/room/')) {
    const code = pathname.replace(/\/+$/, '').slice('/online/room/'.length).trim().toUpperCase();
    return { tab: 'online', onlineRoomCode: code || undefined, isExplicitPath: true };
  }
  if (norm.startsWith('/online/paipu/')) {
    const pid = decodeURIComponent(pathname.replace(/\/+$/, '').slice('/online/paipu/'.length).trim());
    return { tab: 'online', onlinePaipuId: pid || undefined, isExplicitPath: true };
  }
  if (norm === '/models') return { tab: 'models', isExplicitPath: true };
  if (norm === '/arena' || norm === '/benchmark') return { tab: 'arena', isExplicitPath: true };
  if (norm === '/history') return { tab: 'history', isExplicitPath: true };
  if (norm === '/settings' || norm === '/account') return { tab: 'settings', isExplicitPath: true };
  if (norm === '/yaku') return { tab: 'play', openYakuModal: true, isExplicitPath: true };
  if (norm === '/studio') return { tab: 'studio', isExplicitPath: true };
  if (norm === '/paipu' || norm === '/viewer') {
    return { tab: 'paipu', isExplicitPath: true };
  }
  if (norm.startsWith('/share/')) {
    const rawId = pathname.replace(/\/+$/, '').slice('/share/'.length).trim();
    let shareId = rawId;
    try {
      shareId = decodeURIComponent(rawId);
    } catch {
      // keep raw
    }
    return { tab: 'paipu', shareId: shareId || undefined, isExplicitPath: true };
  }
  if (norm.startsWith('/paipu/')) {
    const rawId = pathname.replace(/\/+$/, '').slice('/paipu/'.length);
    let matchId = rawId;
    try {
      matchId = decodeURIComponent(rawId);
    } catch {
      // keep raw
    }
    return { tab: 'paipu', matchId: matchId || undefined, isExplicitPath: true };
  }

  return { tab: 'online', isExplicitPath: false };
}

export function syncBrowserUrl(targetPath: string, mode: 'push' | 'replace' = 'push'): void {
  if (typeof window === 'undefined' || !window.history) return;
  try {
    const current = window.location.pathname.replace(/\/+$/, '') || '/';
    const normalizedTarget = targetPath.replace(/\/+$/, '') || '/';
    if (current === normalizedTarget && !window.location.search) return;
    if (mode === 'replace') {
      window.history.replaceState(null, '', normalizedTarget);
    } else {
      window.history.pushState(null, '', normalizedTarget);
    }
  } catch {
    // ignore restricted origins
  }
}

export function syncDocumentTitle(key: AppRouteTab | 'yaku'): void {
  if (typeof document === 'undefined') return;
  document.title = ROUTE_TITLES[key] || ROUTE_TITLES.play;
}
