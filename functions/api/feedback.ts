/**
 * Cloudflare Pages Function: `/api/feedback`
 * Relays in-app user feedback & bug reports to Discord:
 *  - If `env.DISCORD_WEBHOOK_URL` is configured on this Pages project, posts a rich Discord Embed directly.
 *  - Otherwise relays server-to-server to `https://paipu-api.cnabe.stream/api/feedback` with `[작연 · majong-party]` tag
 *    so feedback works out-of-the-box with zero CORS errors.
 */

interface Env {
  DISCORD_WEBHOOK_URL?: string;
  FEEDBACK_RELAY_URL?: string;
}

const CAT_LABELS: Record<string, string> = {
  bug: '🐛 버그 제보',
  ui: '🎨 UI 오류',
  feature: '💡 기능 건의',
  other: '💬 기타 의견',
};

const CAT_COLORS: Record<string, number> = {
  bug: 0xef4444,
  ui: 0xf59e0b,
  feature: 0x6366f1,
  other: 0x10b981,
};

const ALLOWED_ORIGINS = new Set([
  'https://mahjong-party.cnabe.stream',
  'https://majong-party.pages.dev',
  'https://appassets.androidplatform.net',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

function corsHeaders(req?: Request): Record<string, string> {
  const origin = req?.headers.get('Origin') || '';
  if (!ALLOWED_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function json(body: unknown, status = 200, req?: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(req),
    },
  });
}

export async function onRequestOptions(context: { request: Request }): Promise<Response> {
  return new Response(null, { status: 204, headers: corsHeaders(context.request) });
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  try {
    const raw = (await context.request.json().catch(() => null)) as {
      category?: string;
      message?: string;
      contact?: string;
      website?: string;
      meta?: Record<string, string>;
      diagReport?: string;
    } | null;

    if (!raw || typeof raw !== 'object') return json({ ok: false, error: '잘못된 요청 형식입니다.' }, 400, context.request);
    // Honeypot spam filter
    if (raw.website && String(raw.website).trim().length > 0) return json({ ok: true }, 200, context.request);

    const category = String(raw.category || 'other').slice(0, 24);
    const message = String(raw.message || '').trim().slice(0, 1500);
    const contact = String(raw.contact || '').trim().slice(0, 120);
    if (message.length < 5) return json({ ok: false, error: '내용을 5자 이상 적어 주세요.' }, 400, context.request);

    const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
    const rawDiagReport = typeof raw.diagReport === 'string' ? raw.diagReport.trim().slice(0, 64000) : '';
    // Server-side defense-in-depth redaction (tokens & serialized hand/crypto blobs)
    const diagReport = rawDiagReport
      .replace(/\bmp_[A-Za-z0-9_-]{8,}\b/g, 'mp_[REDACTED]')
      .replace(
        /"?(hand|drawnTile|wall|deadWall|revealedHands|concealed|envelope|ciphertext|encKey|privateKey|publicKeySpki|token|authorization)"?\s*:\s*(\[[^\]]*\]|\{[^}]*\}|"[^"]*"|[0-9-]+)/gi,
        '$1:[REDACTED]',
      );

    // Option A: Direct Discord Webhook (if configured in Cloudflare Pages env secrets)
    const webhookUrl = context.env?.DISCORD_WEBHOOK_URL?.trim();
    if (webhookUrl && webhookUrl.startsWith('https://discord.com/api/webhooks/')) {
      const fields: Array<{ name: string; value: string; inline?: boolean }> = [];
      if (contact) fields.push({ name: '연락처', value: contact, inline: true });
      const metaEntries = Object.entries(meta)
        .filter(([k, v]) => Boolean(v) && k !== 'diagLog')
        .slice(0, 8)
        .map(([k, v]) => `**${k}**: ${String(v).slice(0, 120)}`);
      if (metaEntries.length > 0) {
        fields.push({ name: '환경 / 대국 정보', value: metaEntries.join('\n'), inline: false });
      }
      const diagFileName = `jakyeon-diag-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.txt`;
      if (diagReport) {
        const lineCount = diagReport.split('\n').length;
        fields.push({
          name: '진단 로그 첨부',
          value: `\`${diagFileName}\` (${lineCount}줄 · ${(diagReport.length / 1024).toFixed(1)} KB)`,
          inline: false,
        });
      }

      const webhookPayload = {
        username: '작연 (雀宴) 피드백',
        embeds: [
          {
            title: `[작연] ${CAT_LABELS[category] ?? '💬 피드백'}`,
            description: message,
            color: CAT_COLORS[category] ?? 0x6366f1,
            fields,
            footer: { text: 'mahjong-party.cnabe.stream' },
            timestamp: new Date().toISOString(),
          },
        ],
      };

      let discordRes: Response;
      if (diagReport) {
        const form = new FormData();
        form.append('payload_json', JSON.stringify(webhookPayload));
        form.append(
          'files[0]',
          new Blob([diagReport], { type: 'text/plain; charset=utf-8' }),
          diagFileName,
        );
        discordRes = await fetch(webhookUrl, { method: 'POST', body: form });
      } else {
        discordRes = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(webhookPayload),
        });
      }
      if (!discordRes.ok) {
        return json({ ok: false, error: '디스코드 전송에 실패했어요.' }, 502, context.request);
      }
      return json({ ok: true }, 200, context.request);
    }

    // Option B: Relay server-to-server to shared cnabe.stream feedback API
    const relayUrl = context.env?.FEEDBACK_RELAY_URL?.trim() || 'https://paipu-api.cnabe.stream/api/feedback';
    const relayMsg = diagReport
      ? `[작연 · mahjong-party]\n${message}\n\n[최근 진단 로그]\n\`\`\`\n${diagReport.slice(-500)}\n\`\`\``
      : `[작연 · mahjong-party]\n${message}`;
    const relayPayload = {
      category,
      message: relayMsg.slice(0, 1900),
      contact,
      website: '',
      meta: {
        ...meta,
        view: `mahjong-party:${meta.view || 'lobby'}`,
      },
    };
    const relayRes = await fetch(relayUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://paipu-review.cnabe.stream',
      },
      body: JSON.stringify(relayPayload),
    });
    if (!relayRes.ok) {
      return json({ ok: false, error: '피드백 서버 응답 오류입니다. 잠시 후 다시 시도해 주세요.' }, 502, context.request);
    }
    return json({ ok: true }, 200, context.request);
  } catch {
    return json({ ok: false, error: '피드백 처리 중 오류가 발생했어요.' }, 500, context.request);
  }
}
