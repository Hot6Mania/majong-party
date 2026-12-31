/**
 * Match History & Botzone JSONL Export View (`대국 기록`).
 */

import { MATCH_LENGTH_LABELS } from '../mcr/mcrGame.ts';
import { WIND_CHARS } from '../mcr/tiles.ts';
import { YAKU_INFO_MAP } from '../mcr/yakuCatalog.ts';
import { type SavedMatchRecord, deleteMatchRecord, listMatchRecords } from '../storage/matchHistory.ts';

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function downloadText(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function renderHistoryView(
  container: HTMLElement,
  onOpenPaipu?: (rec: SavedMatchRecord) => void,
): Promise<void> {
  const records = await listMatchRecords();

  container.innerHTML = `
    <div class="mp-page">
      <div class="mp-page-head">
        <div>
          <h2>대국 기록 · 패보 복기</h2>
          <p class="mp-sub">완료된 대국의 패보를 다시 보거나 로컬 AI 모델로 전 국면 복기를 실행할 수 있습니다.</p>
        </div>
        <div class="mp-stat-pill">총 <b>${records.length}</b> 대국</div>
      </div>

      ${
        records.length === 0
          ? `<div class="mp-empty-box">저장된 대국 기록이 없습니다. 첫 대국을 마치면 이곳에서 패보 보기와 AI 복기를 이용할 수 있습니다.</div>`
          : `<div class="mp-hist-list">
              ${records
                .map((rec: SavedMatchRecord) => {
                  const ranked = rec.players
                    .map((p, idx) => ({ p, score: rec.finalScores[idx] }))
                    .sort((a, b) => b.score - a.score);
                  const dateStr = new Date(rec.savedAt).toLocaleString('ko-KR');
                  const reviewBadge = rec.aiReview
                    ? `<span class="rv-grade grade-${rec.aiReview.grade.replace('+', 'p')}">${rec.aiReview.grade}</span> <span class="hc-date">일치율 ${rec.aiReview.top1Rate.toFixed(1)}%</span>`
                    : '';
                  const roundsHtml = rec.rounds
                    .map((r) => {
                      const s = r.settlement;
                      if (s.kind === 'draw') {
                        return `<span class="hr-pill is-draw">${WIND_CHARS[r.roundWind]}${r.roundNumber} 황패</span>`;
                      }
                      const wName = rec.players[s.winnerPlayerIdx ?? 0]?.name ?? '?';
                      const topYaku = s.scoreResult?.yakus[0]
                        ? YAKU_INFO_MAP.get(s.scoreResult.yakus[0].yaku)?.nameKo ?? ''
                        : '';
                      return `<span class="hr-pill is-hu">${WIND_CHARS[r.roundWind]}${r.roundNumber} ${esc(wName)} ${s.totalPointsWithFlowers}점 ${esc(topYaku)}</span>`;
                    })
                    .join('');
                  return `
                    <div class="mp-hist-card">
                      <div class="hc-head">
                        <div>
                          <strong>${esc(MATCH_LENGTH_LABELS[rec.matchLength])}</strong>
                          <span class="hc-date">${esc(dateStr)} · ${rec.rounds.length}국</span>
                          ${reviewBadge}
                        </div>
                        <div class="hc-actions">
                          <button class="mp-btn mp-btn-sm mp-btn-primary hc-open-btn" data-id="${esc(rec.id)}">패보 보기 · AI 복기</button>
                          <button class="mp-btn mp-btn-sm hc-export-btn" data-id="${esc(rec.id)}">JSONL</button>
                          <button class="mp-btn mp-btn-sm mp-btn-danger hc-del-btn" data-id="${esc(rec.id)}">삭제</button>
                        </div>
                      </div>
                      <div class="hc-ranks">
                        ${ranked
                          .map(
                            (r, i) => `
                          <div class="hc-rank-item ${r.p.isHuman ? 'is-human' : ''}">
                            <span class="rank-no">${i + 1}위</span>
                            <span class="rank-name">${esc(r.p.name)}</span>
                            <span class="rank-score ${r.score >= 0 ? 'pos' : 'neg'}">${r.score > 0 ? `+${r.score}` : r.score}</span>
                          </div>`,
                          )
                          .join('')}
                      </div>
                      <div class="hc-rounds">${roundsHtml}</div>
                    </div>`;
                })
                .join('')}
            </div>`
      }
    </div>
  `;

  container.querySelectorAll<HTMLButtonElement>('.hc-open-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rec = records.find((r) => r.id === btn.dataset.id);
      if (rec && onOpenPaipu) onOpenPaipu(rec);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('.hc-export-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rec = records.find((r) => r.id === btn.dataset.id);
      if (rec) downloadText(`mahjong-party-${rec.id}.jsonl`, rec.botzoneJsonl);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('.hc-del-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await deleteMatchRecord(btn.dataset.id!);
      await renderHistoryView(container, onOpenPaipu);
    });
  });
}
