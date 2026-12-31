/**
 * Player Reporting & Moderation Service for 작연(雀宴) Online.
 *
 * Features:
 *  - Duplicate report protection (1 report per reporter->target per match)
 *  - Daily report cap (10 reports / 24h) to prevent report-spam abuse
 *  - Automatic server telemetry attachment (disconnect turns, timeout ratio, nickname history)
 *  - Optional Discord Admin Webhook relay for immediate moderation visibility
 *  - Admin sanction helpers (force nickname reset, ranked cooldown, account ban)
 */

import { randomUUID } from 'node:crypto';
import type { OnlineDatabase } from '../db/database.ts';

export type ReportCategory = 'stall' | 'cheat' | 'nickname' | 'abandon' | 'other';

const VALID_CATEGORIES = new Set<ReportCategory>(['stall', 'cheat', 'nickname', 'abandon', 'other']);
const CAT_LABELS: Record<ReportCategory, string> = {
  stall: '⏳ 고의 지연 (시간 끌기)',
  cheat: '🚨 부정행위 의심 (고스팅/티밍/AI 대리)',
  nickname: '🚫 부적절한 닉네임',
  abandon: '⚡ 고의 탈주 / 방해',
  other: '💬 기타 신고',
};

export interface SubmitReportInput {
  reporterId: string;
  targetUserId: string;
  matchId?: string | null;
  roundIndex?: number | null;
  category: string;
  detail: string;
  telemetry?: Record<string, unknown>;
}

export class ReportService {
  private readonly store: OnlineDatabase;
  private readonly discordWebhookUrl: string;

  constructor(store: OnlineDatabase, opts?: { discordWebhookUrl?: string }) {
    this.store = store;
    this.discordWebhookUrl = (opts?.discordWebhookUrl ?? process.env.DISCORD_REPORT_WEBHOOK_URL ?? '').trim();
  }

  async submitReport(input: SubmitReportInput): Promise<{ ok: true; reportId: string } | { ok: false; error: string }> {
    if (input.reporterId === input.targetUserId) {
      return { ok: false, error: '본인은 신고할 수 없어요.' };
    }
    const category = VALID_CATEGORIES.has(input.category as ReportCategory)
      ? (input.category as ReportCategory)
      : 'other';
    const detail = String(input.detail || '').trim().slice(0, 1000);
    if (detail.length < 3) {
      return { ok: false, error: '신고 사유를 3자 이상 입력해 주세요.' };
    }

    const target = this.store.db
      .prepare('SELECT id, nickname, nickname_tag, rating, abandon_count FROM users WHERE id = ?')
      .get(input.targetUserId) as
      | { id: string; nickname: string; nickname_tag: string; rating: number; abandon_count: number }
      | undefined;
    if (!target) {
      return { ok: false, error: '신고 대상 유저를 찾을 수 없어요.' };
    }

    const now = Date.now();
    // Rate limit: max 10 reports per 24h per reporter
    const dailyRow = this.store.db
      .prepare('SELECT COUNT(*) AS cnt FROM reports WHERE reporter_id = ? AND created_at > ?')
      .get(input.reporterId, now - 24 * 3600_000) as { cnt: number };
    if (dailyRow.cnt >= 10) {
      return { ok: false, error: '하루 최대 신고 가능 횟수(10회)를 초과했어요.' };
    }

    // Prevent duplicate report for same (reporter, target, match)
    if (input.matchId) {
      const dup = this.store.db
        .prepare('SELECT 1 FROM reports WHERE reporter_id = ? AND target_user_id = ? AND match_id = ?')
        .get(input.reporterId, input.targetUserId, input.matchId);
      if (dup) {
        return { ok: false, error: '이미 이 대국에서 해당 플레이어를 신고했어요.' };
      }
    }

    // Attach match telemetry from DB if available
    let dbTelemetry: Record<string, unknown> = {};
    if (input.matchId) {
      const mp = this.store.db
        .prepare('SELECT disconnect_turns, total_turns, abandoned, final_score FROM match_players WHERE match_id = ? AND user_id = ?')
        .get(input.matchId, input.targetUserId) as Record<string, unknown> | undefined;
      if (mp) dbTelemetry = mp;
    }

    const mergedTelemetry = {
      targetDisplayName: `${target.nickname}#${target.nickname_tag}`,
      targetRating: target.rating,
      targetAbandonCount: target.abandon_count,
      ...dbTelemetry,
      ...(input.telemetry ?? {}),
    };

    const reportId = randomUUID();
    this.store.db
      .prepare(`
        INSERT INTO reports (
          id, reporter_id, target_user_id, match_id, round_index,
          category, detail, telemetry_json, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
      `)
      .run(
        reportId,
        input.reporterId,
        input.targetUserId,
        input.matchId ?? null,
        input.roundIndex ?? null,
        category,
        detail,
        JSON.stringify(mergedTelemetry),
        now,
      );

    // Fire-and-forget Discord admin notification if webhook configured
    if (this.discordWebhookUrl.startsWith('https://discord.com/api/webhooks/')) {
      void this.relayToDiscord({
        reportId,
        category,
        detail,
        matchId: input.matchId ?? null,
        roundIndex: input.roundIndex ?? null,
        telemetry: mergedTelemetry,
      });
    }

    return { ok: true, reportId };
  }

  listOpenReports(limit = 50): Array<{
    id: string;
    reporterId: string;
    targetUserId: string;
    matchId: string | null;
    roundIndex: number | null;
    category: string;
    detail: string;
    telemetry: Record<string, unknown>;
    status: string;
    createdAt: number;
  }> {
    const rows = this.store.db
      .prepare('SELECT * FROM reports ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit))) as any[];
    return rows.map((r) => ({
      id: r.id,
      reporterId: r.reporter_id,
      targetUserId: r.target_user_id,
      matchId: r.match_id,
      roundIndex: r.round_index,
      category: r.category,
      detail: r.detail,
      telemetry: JSON.parse(r.telemetry_json || '{}'),
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  applyAdminSanction(params: {
    targetUserId: string;
    action: 'warn' | 'ban_ranked_hours' | 'ban_account' | 'unban' | 'reset_nickname';
    hours?: number;
    reportId?: string;
  }): { ok: true } | { ok: false; error: string } {
    const user = this.store.db.prepare('SELECT id FROM users WHERE id = ?').get(params.targetUserId);
    if (!user) return { ok: false, error: '대상 유저를 찾을 수 없어요.' };
    const now = Date.now();
    this.store.transaction(() => {
      if (params.action === 'ban_ranked_hours') {
        const hrs = Math.max(1, Math.min(24 * 30, Number(params.hours) || 24));
        this.store.db
          .prepare('UPDATE users SET match_ban_until = ? WHERE id = ?')
          .run(now + hrs * 3600_000, params.targetUserId);
      } else if (params.action === 'ban_account') {
        this.store.db
          .prepare(`UPDATE users SET account_status = 'banned' WHERE id = ?`)
          .run(params.targetUserId);
        this.store.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(params.targetUserId);
      } else if (params.action === 'unban') {
        this.store.db
          .prepare(`UPDATE users SET account_status = 'active', match_ban_until = 0 WHERE id = ?`)
          .run(params.targetUserId);
      } else if (params.action === 'reset_nickname') {
        const safeNick = `작연유저`;
        this.store.db
          .prepare('UPDATE users SET nickname = ?, nickname_norm = ? WHERE id = ?')
          .run(safeNick, safeNick, params.targetUserId);
      }
      if (params.reportId) {
        this.store.db
          .prepare(`UPDATE reports SET status = 'actioned' WHERE id = ?`)
          .run(params.reportId);
      }
    });
    return { ok: true };
  }

  private async relayToDiscord(payload: {
    reportId: string;
    category: ReportCategory;
    detail: string;
    matchId: string | null;
    roundIndex: number | null;
    telemetry: Record<string, unknown>;
  }): Promise<void> {
    try {
      const fields = [
        { name: '대상 유저', value: String(payload.telemetry.targetDisplayName ?? 'unknown'), inline: true },
        { name: '레이팅 / 이탈누적', value: `${payload.telemetry.targetRating ?? '-'} R / ${payload.telemetry.targetAbandonCount ?? 0}회`, inline: true },
      ];
      if (payload.matchId) {
        fields.push({
          name: '대국 / 패보',
          value: `\`${payload.matchId}\`${payload.roundIndex !== null ? ` (${payload.roundIndex + 1}국)` : ''}\nhttps://mahjong-party.cnabe.stream/online/paipu/${payload.matchId}`,
          inline: false,
        });
      }
      await fetch(this.discordWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: '작연 (雀宴) 온라인 신고 알림',
          embeds: [
            {
              title: `[온라인 신고] ${CAT_LABELS[payload.category]}`,
              description: payload.detail,
              color: 0xef4444,
              fields,
              footer: { text: `reportId: ${payload.reportId}` },
              timestamp: new Date().toISOString(),
            },
          ],
        }),
      });
    } catch {
      // Never fail user report if Discord webhook is unreachable
    }
  }
}
