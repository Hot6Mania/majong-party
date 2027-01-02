/**
 * Cloudflare Pages Function: `/api/model-proxy`
 * Strict allowlist streaming proxy for 작연(雀宴 · Mahjong Party) FP16 ONNX model assets
 * hosted on GitHub Releases (`Hot6Mania/majong-party` tag `models-v1`) so browsers can
 * install any of the 9 MCR AI models into local OPFS with zero CORS errors.
 */

const ALLOWED_FILES = new Set([
  'kdens_s0.fp16.onnx',
  'kdens_s1.fp16.onnx',
  'kdens_s2.fp16.onnx',
  'aug_s0.fp16.onnx',
  'kd10_s8.fp16.onnx',
  'rl_l7b.fp16.onnx',
  'hzl_rlv6_m250.fp16.onnx',
  'fieldclone.fp16.onnx',
  'arthals_resnet20.fp16.onnx',
  'mars_transformer_bc.fp16.onnx',
  'mars_transformer_ppo.fp16.onnx',
  'dealin_pc_v2.fp16.onnx',
  'mahjong-yolo26n.onnx',
]);

const EXTERNAL_MODEL_URLS: Record<string, string> = {
  'mahjong-yolo26n.onnx':
    'https://raw.githubusercontent.com/nikmomo/Mahjong-YOLO/main/models/nano/mahjong-yolo26n.onnx',
};

const RELEASE_BASE = 'https://github.com/Hot6Mania/majong-party/releases/download/models-v1';
const ALLOWED_HOSTS = new Set([
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'raw.githubusercontent.com',
]);

export async function onRequestGet(context: { request: Request }): Promise<Response> {
  const url = new URL(context.request.url);
  const rawFile = (url.searchParams.get('file') || '').trim();
  const rawId = (url.searchParams.get('id') || '').trim();
  const file = rawFile || (rawId === 'vision-yolo26n' ? 'mahjong-yolo26n.onnx' : '');
  if (!ALLOWED_FILES.has(file)) {
    return Response.json({ ok: false, error: 'Unsupported model asset' }, { status: 400 });
  }

  let next = new URL(EXTERNAL_MODEL_URLS[file] ?? `${RELEASE_BASE}/${encodeURIComponent(file)}`);
  for (let hop = 0; hop <= 5; hop++) {
    if (next.protocol !== 'https:' || !ALLOWED_HOSTS.has(next.hostname)) {
      return Response.json({ ok: false, error: 'Blocked redirect host' }, { status: 502 });
    }
    const res = await fetch(next.href, {
      redirect: 'manual',
      headers: { 'User-Agent': 'majong-party-model-proxy/1.0' },
    });
    if (res.status === 200 && res.body) {
      const headers = new Headers();
      headers.set('Content-Type', 'application/octet-stream');
      headers.set('Cache-Control', 'public, max-age=604800');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Access-Control-Allow-Origin', '*');
      const cl = res.headers.get('content-length');
      if (cl) headers.set('Content-Length', cl);
      return new Response(res.body, { status: 200, headers });
    }
    const loc = res.headers.get('location');
    if (loc && [301, 302, 303, 307, 308].includes(res.status)) {
      next = new URL(loc, next);
      continue;
    }
    return Response.json({ ok: false, error: `Upstream HTTP ${res.status}` }, { status: 502 });
  }
  return Response.json({ ok: false, error: 'Too many redirects' }, { status: 502 });
}
