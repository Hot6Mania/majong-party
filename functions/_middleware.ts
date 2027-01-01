/**
 * Cloudflare Pages Edge Middleware for 작연 (雀宴 · Mahjong Party)
 * (ported from paipu-review's `functions/_middleware.ts`):
 *  - Serves per-tab Open Graph preview metadata (`/`, `/play`, `/models`, `/history`, `/paipu`, `/yaku`)
 *    for social link-preview crawlers (Discord, KakaoTalk, Slack, X, etc.) and search engines.
 *  - Prevents missing static assets (`/assets/*`, `.js`, `.css`, `.wasm`, `.png`, `.svg`) from ever
 *    being poison-cached as SPA HTML fallback.
 */

const PREVIEW_BOT_RE =
  /discordbot|twitterbot|facebookexternalhit|slackbot|telegrambot|whatsapp|kakaotalk-scrap|kakaotalk/i;

const SEARCH_ENGINE_BOT_RE =
  /googlebot|bingbot|yeti|daum|naver|duckduckbot|applebot|slurp/i;

const TAB_META: Record<string, { title: string; description: string }> = {
  '/': {
    title: '작연 (雀宴 · Mahjong Party) · 국표마작 AI 대국',
    description: '내 기기에서 직접 돌아가는 국표마작(MCR) 딥러닝 AI 대국 · 실시간 코칭 · 패보 복기',
  },
  '/play': {
    title: 'AI 대국 · 작연 (雀宴 · Mahjong Party)',
    description: 'KDens3 · Mars Transformer PPO · Arthals ResNet20 등 최강 국표마작 AI와 실시간 대국',
  },
  '/online': {
    title: '온라인 대전 (시즌 0) · 작연 (雀宴 · Mahjong Party)',
    description: '5+20초 단위전 · 레이팅 매칭 · 대회전 · 우인전 · 10분 딜레이 관전 및 온라인 패보 AI 복기',
  },
  '/models': {
    title: '모델 보관함 · 작연 (雀宴 · Mahjong Party)',
    description: '국표마작 온디바이스 딥러닝 AI 모델 다운로드 및 커스텀 ONNX 모델 관리',
  },
  '/history': {
    title: '대국 기록 · 작연 (雀宴 · Mahjong Party)',
    description: '저장된 국표마작 대국 기록 열람, 패보 재생 및 AI 정밀 복기',
  },
  '/paipu': {
    title: '패보 복기 · 작연 (雀宴 · Mahjong Party)',
    description: '국면별 패산·방총패·상대 손패 확인 및 온디바이스 딥러닝 AI 복기',
  },
  '/yaku': {
    title: '역 도감 · 작연 (雀宴 · Mahjong Party)',
    description: '국제 공식 국표마작 81역 점수표·조건·검색 도감',
  },
  '/studio': {
    title: '국면 스튜디오 · 작연 (雀宴 · Mahjong Party)',
    description: '국표마작 국면 자유 편집 · 이어치기 · 다중 AI 모델 비교 · 나니키루 이미지 생성',
  },
};

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPreviewHtml(url: URL): string {
  const norm = url.pathname.replace(/\/+$/, '').toLowerCase() || '/';
  const key = norm.startsWith('/paipu/') ? '/paipu' : norm;
  const meta = TAB_META[key] || TAB_META['/'];
  const canonicalUrl = `${url.origin}${norm === '/' ? '/' : norm}`;
  const imageUrl = `${url.origin}/brand/og-preview.png?v=3`;

  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${escHtml(canonicalUrl)}" />
  <title>${escHtml(meta.title)}</title>
  <meta name="description" content="${escHtml(meta.description)}" />
  <meta name="theme-color" content="#0c121b" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="작연 (Mahjong Party)" />
  <meta property="og:url" content="${escHtml(canonicalUrl)}" />
  <meta property="og:title" content="${escHtml(meta.title)}" />
  <meta property="og:description" content="${escHtml(meta.description)}" />
  <meta property="og:image" content="${escHtml(imageUrl)}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="작연 (雀宴 · Mahjong Party) 국표마작 딥러닝 AI 대국 플랫폼" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escHtml(meta.title)}" />
  <meta name="twitter:description" content="${escHtml(meta.description)}" />
  <meta name="twitter:image" content="${escHtml(imageUrl)}" />
</head>
<body>
  <h1>${escHtml(meta.title)}</h1>
  <p>${escHtml(meta.description)}</p>
</body>
</html>`;
}

export async function onRequest(context: {
  request: Request;
  next: () => Promise<Response>;
}): Promise<Response> {
  const url = new URL(context.request.url);
  const ua = (context.request.headers.get('user-agent') || '').trim();

  // Pass API endpoints through untouched
  if (url.pathname.startsWith('/api/')) {
    return context.next();
  }

  // Social preview bots & search crawlers receive clean per-tab Open Graph HTML
  if (
    ua &&
    (PREVIEW_BOT_RE.test(ua) || SEARCH_ENGINE_BOT_RE.test(ua)) &&
    !/\.(png|ico|svg|jpg|jpeg|webp|xml|txt|webmanifest|js|css|wasm|mp3|wav|ogg)$/i.test(url.pathname)
  ) {
    return new Response(buildPreviewHtml(url), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const response = await context.next();
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  const isStaticAssetReq =
    url.pathname.startsWith('/assets/') ||
    /\.(?:js|mjs|css|wasm|json|svg|png|ico|webp|webmanifest|mp3|wav|ogg)$/i.test(url.pathname);
  if (isStaticAssetReq && ct.includes('text/html')) {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  return response;
}
