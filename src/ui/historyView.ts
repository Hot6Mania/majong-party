/**
 * Match History & Main-Route External Batch AI Review View (`대국 기록`).
 *
 * Users can pick any subset of installed deep-learning AI engines and run full-match
 * AI review directly from this page (with live progress), then open the Paipu Viewer
 * with all selected engine results pre-loaded instantaneously.
 */

import { MATCH_LENGTH_LABELS } from '../mcr/mcrGame.ts';
import { WIND_CHARS } from '../mcr/tiles.ts';
import { YAKU_INFO_MAP } from '../mcr/yakuCatalog.ts';
import { onlineClient } from '../online/onlineClient.ts';
import { runMatchAiReview } from '../replay/mcrAiReview.ts';
import type { McrAiDecisionProvider } from '../session/types.ts';
import {
  getLastCloudSyncAt,
  publishSharedMatch,
  syncAllWithCloud,
} from '../storage/cloudSync.ts';
import {
  type SavedMatchRecord,
  deleteMatchRecord,
  getSavedMatchReview,
  getSavedMatchReviews,
  listMatchRecords,
  saveMatchRecord,
  upsertSavedMatchReview,
} from '../storage/matchHistory.ts';
import {
  DEFAULT_COACH_MODEL_ID,
  MCR_MODEL_MAP,
  REVIEW_MODEL_BUNDLES,
  getModelAbbr,
  isNeuralCatalogEntry,
  loadSelectedReviewModelIds,
  saveSelectedReviewModelIds,
} from '../storage/mcrModelCatalog.ts';
import { downloadRemoteModelToVault, listVaultModels } from '../storage/mcrModelVault.ts';
import { openModelDetailModal } from './modelDetailModal.ts';
import { inspectAllModelStatuses } from './modelsView.ts';
import { getModelAccentColor } from './scenarioStudioModal.ts';
import { showNativeToast } from './updateModal.ts';

function fmtShareKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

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

interface InstalledNeuralModel {
  id: string;
  name: string;
  shortName: string;
  abbr: string;
  color: string;
  styleTag: string;
}

export async function renderHistoryView(
  container: HTMLElement,
  aiProvider: McrAiDecisionProvider,
  onOpenPaipu?: (rec: SavedMatchRecord) => void,
): Promise<void> {
  container.innerHTML = `<div class="mp-loading" role="status" aria-live="polite">대국 기록을 불러오고 있습니다…</div>`;
  let records = await listMatchRecords();
  const [statuses, vaultFiles] = await Promise.all([inspectAllModelStatuses(), listVaultModels()]);

  const availableModels: InstalledNeuralModel[] = statuses
    .filter((s) => s.ready && isNeuralCatalogEntry(s.entry))
    .map((s) => ({
      id: s.entry.id,
      name: s.entry.name,
      shortName: s.entry.shortName || s.entry.name,
      abbr: getModelAbbr(s.entry.id, s.entry.shortName || s.entry.name),
      color: s.entry.accentColor || '#60a5fa',
      styleTag: s.entry.styleTag,
    }));
  for (const cm of vaultFiles) {
    if (cm.customModelId) {
      const nm = cm.customName || cm.fileName;
      availableModels.push({
        id: cm.customModelId,
        name: `[커스텀] ${nm}`,
        shortName: nm,
        abbr: getModelAbbr(cm.customModelId, nm),
        color: '#a78bfa',
        styleTag: '직접 등록한 신경망',
      });
    }
  }

  let selectedIds = loadSelectedReviewModelIds(availableModels.map((m) => m.id));
  const targetSeatByMatch = new Map<string, number>();
  let runningMatchId: string | null = null;
  let runningStatusText = '';
  let runningPct = 0;
  let downloadingStarter = false;
  let syncingCloud = false;
  let sharingMatchId: string | null = null;

  const getTargetPlayerIdx = (rec: SavedMatchRecord): number => {
    const saved = targetSeatByMatch.get(rec.id);
    if (saved !== undefined) return saved;
    const human = rec.players.find((p) => p.isHuman);
    return human ? human.playerIdx : 0;
  };

  const render = () => {
    const selSet = new Set(selectedIds);
    const engineBarHtml =
      availableModels.length === 0
        ? `
          <div class="mp-rv-engine-bar is-empty">
            <div class="reb-copy">
              <strong>딥러닝 AI 모델이 아직 설치되어 있지 않아요</strong>
              <span>패보 일괄 AI 복기를 실행하려면 먼저 딥러닝 모델을 내려받아 주세요.</span>
            </div>
            <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="hist-dl-starter" ${downloadingStarter ? 'disabled' : ''}>
              ${downloadingStarter ? 'HZL-RLV6 내려받는 중…' : '⬇ 기본 추천 코치 HZL-RLV6 · 93.4 MB 받기'}
            </button>
          </div>
        `
        : `
          <div class="mp-rv-engine-bar">
            <div class="reb-head">
              <div class="reb-title-grp">
                <strong>일괄 복기할 AI 엔진 선택</strong>
                <span class="reb-sub">선택한 ${selectedIds.length}종만 대국 전체 복기 · 패보 안에서도 동일한 선택이 연동됩니다</span>
              </div>
              <div class="reb-presets">
                ${REVIEW_MODEL_BUNDLES.map(
                  (b) =>
                    `<button type="button" class="mp-btn mp-btn-xs" data-hist-bundle="${esc(b.id)}" title="${esc(b.desc)}" ${runningMatchId ? 'disabled' : ''}>${esc(b.label)}</button>`,
                ).join('')}
                <button type="button" class="mp-btn mp-btn-xs" id="hist-sel-all" ${runningMatchId ? 'disabled' : ''}>전체 ${availableModels.length}종</button>
              </div>
            </div>
            <div class="reb-chips">
              ${availableModels
                .map((m) => {
                  const active = selSet.has(m.id);
                  const canDetail = MCR_MODEL_MAP.has(m.id);
                  return `
                    <span class="reb-chip-wrap">
                      <button type="button" class="reb-chip ${active ? 'is-active' : ''}" data-hist-eng="${esc(m.id)}" ${runningMatchId ? 'disabled' : ''} style="--eng-c:${esc(m.color)}" title="${esc(m.name)} · ${esc(m.styleTag)}">
                        <span class="reb-dot"></span>
                        <b class="reb-abbr">${esc(m.abbr)}</b>
                        <span class="reb-name">${esc(m.shortName)}</span>
                      </button>
                      ${canDetail ? `<button type="button" class="reb-info-btn" data-open-model-detail="${esc(m.id)}" title="${esc(m.name)} 상세 설명">ⓘ</button>` : ''}
                    </span>
                  `;
                })
                .join('')}
            </div>
          </div>
        `;

    const isAuthed = Boolean(onlineClient.getToken());
    const lastSyncAt = getLastCloudSyncAt();
    container.innerHTML = `
      <div class="mp-page">
        <div class="mp-page-head">
          <div>
            <h2>대국 기록 · AI 일괄 복기</h2>
            <p class="mp-sub">대국 패보와 AI 복기 결과를 극한 압축(MCRZ1+Brotli-11)으로 기기 간 동기화하고, 짧은 링크로 다른 계정과 공유할 수 있어요.</p>
          </div>
          <div class="mp-stat-group">
            <div class="mp-stat-pill">총 <b>${records.length}</b> 대국</div>
            ${
              isAuthed
                ? `<button type="button" class="mp-btn mp-btn-sm" id="hist-sync-now" ${syncingCloud ? 'disabled' : ''} title="${lastSyncAt ? `최근 동기화: ${new Date(lastSyncAt).toLocaleString('ko-KR')}` : '계정 클라우드 양방향 동기화'}">
                    ${syncingCloud ? '동기화 중…' : '클라우드 동기화'}
                  </button>`
                : ''
            }
          </div>
        </div>

        ${engineBarHtml}

        ${
          records.length === 0
            ? `<div class="mp-empty-box">저장된 대국 기록이 없습니다. 첫 대국을 마치면 이곳에서 패보 보기와 AI 일괄 복기를 이용할 수 있습니다.</div>`
            : `<div class="mp-hist-list">
                ${records
                  .map((rec: SavedMatchRecord) => {
                    const ranked = rec.players
                      .map((p, idx) => ({ p, score: rec.finalScores[idx] }))
                      .sort((a, b) => b.score - a.score);
                    const dateStr = new Date(rec.savedAt).toLocaleString('ko-KR');
                    const targetPIdx = getTargetPlayerIdx(rec);
                    const povReviews = getSavedMatchReviews(rec, targetPIdx);
                    const pendingCount = selectedIds.filter(
                      (mid) => !getSavedMatchReview(rec, targetPIdx, mid),
                    ).length;
                    const isThisRunning = runningMatchId === rec.id;

                    const reviewedChipsHtml =
                      povReviews.length > 0
                        ? `<div class="hc-reviewed-strip">
                            ${povReviews
                              .map((rv) => {
                                const cat = MCR_MODEL_MAP.get(rv.modelId);
                                const abbr = getModelAbbr(rv.modelId, cat?.shortName ?? rv.modelName);
                                const fullName = cat?.name ?? rv.modelName;
                                const col = getModelAccentColor(rv.modelId);
                                const evTag =
                                  rv.avgEvLoss !== undefined
                                    ? ` · EV -${rv.avgEvLoss.toFixed(1)}`
                                    : '';
                                return `<span class="hc-rev-chip" style="--eng-c:${esc(col)}" title="${esc(fullName)} · 일치율 ${rv.top1Rate.toFixed(1)}% · 악수 ${rv.blunderCount}회${evTag}">
                                  <i class="hc-rev-dot"></i>
                                  <b>${esc(abbr)}</b>
                                  <span class="rv-grade grade-${rv.grade.replace('+', 'p')}">${rv.grade}</span>
                                  <span>${rv.top1Rate.toFixed(0)}%</span>
                                </span>`;
                              })
                              .join('')}
                          </div>`
                        : `<div class="hc-reviewed-strip is-none"><span>아직 AI 복기 전</span></div>`;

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

                    const batchBtnLabel = isThisRunning
                      ? '복기 중…'
                      : pendingCount > 0
                        ? `선택 복기 (${pendingCount}종)`
                        : `재복기 (${selectedIds.length}종)`;

                    return `
                      <div class="mp-hist-card ${isThisRunning ? 'is-analyzing' : ''}">
                        <div class="hc-head">
                          <div class="hc-title-block">
                            <div class="hc-title-row">
                              <strong>${esc(MATCH_LENGTH_LABELS[rec.matchLength])}</strong>
                              <span class="hc-date">${esc(dateStr)} · ${rec.rounds.length}국</span>
                            </div>
                            ${reviewedChipsHtml}
                          </div>
                          <div class="hc-actions">
                            <select class="mp-select hc-pov-sel" data-pov-match="${esc(rec.id)}" ${runningMatchId ? 'disabled' : ''} title="복기 기준 플레이어 시점">
                              ${(rec.players.length > 0
                                ? rec.players
                                : [0, 1, 2, 3].map((idx) => ({
                                    playerIdx: idx,
                                    name: ['동가', '남가', '서가', '북가'][idx],
                                  }))
                              )
                                .map(
                                  (p) =>
                                    `<option value="${p.playerIdx}" ${p.playerIdx === targetPIdx ? 'selected' : ''}>${esc(p.name)} 시점</option>`,
                                )
                                .join('')}
                            </select>
                            <button type="button" class="mp-btn mp-btn-sm ${pendingCount > 0 ? 'mp-btn-primary' : ''} hc-batch-btn" data-id="${esc(rec.id)}" ${runningMatchId !== null || selectedIds.length === 0 ? 'disabled' : ''}>
                              ${batchBtnLabel}
                            </button>
                            <button type="button" class="mp-btn mp-btn-sm ${pendingCount === 0 && povReviews.length > 0 ? 'mp-btn-primary' : ''} hc-open-btn" data-id="${esc(rec.id)}" ${runningMatchId !== null ? 'disabled' : ''}>
                              ${povReviews.length > 0 ? '복기 보기' : '패보 열기'}
                            </button>
                            <button type="button" class="mp-btn mp-btn-sm hc-share-btn" data-id="${esc(rec.id)}" ${sharingMatchId === rec.id ? 'disabled' : ''} title="대국과 AI 복기 결과를 극한 압축 링크로 공유">
                              ${sharingMatchId === rec.id ? '공유 중…' : '공유'}
                            </button>
                            <button type="button" class="mp-btn mp-btn-sm hc-export-btn" data-id="${esc(rec.id)}">JSONL</button>
                            <button type="button" class="mp-btn mp-btn-sm mp-btn-danger hc-del-btn" data-id="${esc(rec.id)}" ${runningMatchId !== null ? 'disabled' : ''}>삭제</button>
                          </div>
                        </div>
                        ${
                          isThisRunning
                            ? `<div class="hc-batch-prog">
                                <div class="mp-dl-progress-track"><div class="mp-dl-progress-fill" id="hc-prog-fill" style="width:${Math.max(4, runningPct)}%"></div></div>
                                <div class="mp-dl-status" id="hc-prog-txt">${esc(runningStatusText)}</div>
                              </div>`
                            : ''
                        }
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

    // Engine selection toggles & presets
    container.querySelectorAll<HTMLButtonElement>('[data-hist-eng]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.histEng;
        if (!id) return;
        if (selectedIds.includes(id)) {
          if (selectedIds.length <= 1) return; // keep at least 1 selected
          selectedIds = selectedIds.filter((x) => x !== id);
        } else {
          selectedIds = [...selectedIds, id];
        }
        saveSelectedReviewModelIds(selectedIds);
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-hist-bundle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bundle = REVIEW_MODEL_BUNDLES.find((b) => b.id === btn.dataset.histBundle);
        if (!bundle) return;
        const avail = new Set(availableModels.map((m) => m.id));
        const picked = bundle.modelIds.filter((id) => avail.has(id));
        selectedIds = picked.length > 0 ? picked : availableModels.slice(0, Math.min(2, availableModels.length)).map((m) => m.id);
        saveSelectedReviewModelIds(selectedIds);
        render();
      });
    });
    container.querySelector('#hist-sel-all')?.addEventListener('click', () => {
      selectedIds = availableModels.map((m) => m.id);
      saveSelectedReviewModelIds(selectedIds);
      render();
    });

    container.querySelectorAll<HTMLButtonElement>('[data-open-model-detail]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.openModelDetail) openModelDetailModal(btn.dataset.openModelDetail);
      });
    });

    container.querySelector('#hist-dl-starter')?.addEventListener('click', async () => {
      const entry = MCR_MODEL_MAP.get(DEFAULT_COACH_MODEL_ID);
      if (!entry || downloadingStarter) return;
      downloadingStarter = true;
      render();
      try {
        await downloadRemoteModelToVault(entry);
        await renderHistoryView(container, aiProvider, onOpenPaipu);
      } catch {
        downloadingStarter = false;
        render();
      }
    });

    container.querySelectorAll<HTMLSelectElement>('[data-pov-match]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const mid = sel.dataset.povMatch;
        if (mid) {
          targetSeatByMatch.set(mid, Number(sel.value));
          render();
        }
      });
    });

    // External Batch Full-Match AI Review (Main Route!)
    container.querySelectorAll<HTMLButtonElement>('.hc-batch-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rec = records.find((r) => r.id === btn.dataset.id);
        if (!rec || runningMatchId || selectedIds.length === 0) return;
        const targetPIdx = getTargetPlayerIdx(rec);
        const pending = selectedIds.filter((mid) => !getSavedMatchReview(rec, targetPIdx, mid));
        const queue = pending.length > 0 ? pending : [...selectedIds];

        runningMatchId = rec.id;
        runningPct = 4;
        runningStatusText = `${queue.length}개 엔진 전체 대국 복기 준비 중…`;
        render();

        try {
          for (let i = 0; i < queue.length; i++) {
            const mid = queue[i];
            const mInfo = availableModels.find((m) => m.id === mid);
            const mName = mInfo?.name ?? mid;
            const mShort = mInfo?.shortName ?? mid;
            runningStatusText = `[${i + 1}/${queue.length}] ${mShort} 로딩 중…`;
            const txtEl = container.querySelector<HTMLElement>('#hc-prog-txt');
            if (txtEl) txtEl.textContent = runningStatusText;

            const result = await runMatchAiReview(
              rec,
              aiProvider,
              mid,
              mName,
              targetPIdx,
              (done, total) => {
                const frac = total > 0 ? done / total : 1;
                runningPct = Math.round(((i + frac) / queue.length) * 100);
                runningStatusText = `[${i + 1}/${queue.length}] ${mShort} · ${done}/${total}수 분석 중 (${runningPct}%)`;
                const fEl = container.querySelector<HTMLElement>('#hc-prog-fill');
                const tEl = container.querySelector<HTMLElement>('#hc-prog-txt');
                if (fEl) fEl.style.width = `${Math.max(4, runningPct)}%`;
                if (tEl) tEl.textContent = runningStatusText;
              },
            );
            upsertSavedMatchReview(rec, result);
            await saveMatchRecord(rec);
          }
        } catch (err) {
          runningStatusText = `복기 오류: ${err instanceof Error ? err.message : String(err)}`;
        } finally {
          runningMatchId = null;
          records = await listMatchRecords();
          render();
        }
      });
    });

    container.querySelector('#hist-sync-now')?.addEventListener('click', async () => {
      if (syncingCloud) return;
      syncingCloud = true;
      render();
      try {
        const rep = await syncAllWithCloud();
        records = await listMatchRecords();
        showNativeToast(
          `동기화 완료 · 업로드 ${rep.uploaded}건 · 받기 ${rep.downloaded}건 · 복기 병합 ${rep.mergedReviews}건`,
        );
      } catch (err) {
        showNativeToast(err instanceof Error ? err.message : '클라우드 동기화에 실패했어요.');
      } finally {
        syncingCloud = false;
        render();
      }
    });

    container.querySelectorAll<HTMLButtonElement>('.hc-open-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rec = records.find((r) => r.id === btn.dataset.id);
        if (rec && onOpenPaipu) onOpenPaipu(rec);
      });
    });

    container.querySelectorAll<HTMLButtonElement>('.hc-share-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rec = records.find((r) => r.id === btn.dataset.id);
        if (!rec || sharingMatchId) return;
        sharingMatchId = rec.id;
        render();
        try {
          const res = await publishSharedMatch(rec);
          let copied = false;
          try {
            await navigator.clipboard.writeText(res.shareUrl);
            copied = true;
          } catch {
            // Fallback prompt when clipboard permission isn't available
            window.prompt('아래 공유 링크를 복사해 전달해 주세요:', res.shareUrl);
          }
          const savePct =
            res.rawBytes > 0 ? Math.max(0, (1 - res.compressedBytes / res.rawBytes) * 100).toFixed(1) : '0.0';
          const revLabel = res.reviewCount > 0 ? ` · AI 복기 ${res.reviewCount}건 포함` : '';
          showNativeToast(
            `${copied ? '공유 링크 복사 완료!' : '공유 링크 생성 완료!'} (${fmtShareKb(res.rawBytes)} → ${fmtShareKb(res.compressedBytes)}, -${savePct}%${revLabel})`,
          );
        } catch (err) {
          showNativeToast(err instanceof Error ? err.message : '공유 링크 생성에 실패했어요.');
        } finally {
          sharingMatchId = null;
          render();
        }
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
        records = await listMatchRecords();
        render();
      });
    });
  };

  render();

  // Auto-refresh list if background cloud sync finishes pulling matches/AI reviews
  const onCloudSynced = async () => {
    if (!container.isConnected) {
      window.removeEventListener('mp-cloud-synced', onCloudSynced);
      return;
    }
    records = await listMatchRecords();
    render();
  };
  window.addEventListener('mp-cloud-synced', onCloudSynced);

  // Silently trigger cross-device sync when entering History while logged in
  if (onlineClient.getToken()) {
    void syncAllWithCloud()
      .then(async (rep) => {
        if (!container.isConnected) return;
        if (rep.downloaded > 0 || rep.mergedReviews > 0 || rep.deletedLocal > 0) {
          records = await listMatchRecords();
          render();
        }
      })
      .catch(() => {});
  }
}
