/**
 * Local Model Vault & Catalog Management View (`모델 보관함`).
 * Features paipu-review style drag-and-drop file upload zone, clear difficulty tier badges,
 * dual Toss-style + technical specs, and non-technical friendly bridge section.
 */

import { getBotzoneBridgeUrl, setBotzoneBridgeUrl } from '../ai/liveMcrAiPool.ts';
import { getNativeAppInfo, isNativeApp } from '../native/androidBridge.ts';
import {
  MCR_MODEL_CATALOG,
  type McrAiEngineKind,
  type McrModelCatalogEntry,
} from '../storage/mcrModelCatalog.ts';
import {
  type StoredModelFileMeta,
  checkPublicModelExists,
  clearAllVaultModels,
  deleteVaultModel,
  downloadRemoteModelToVault,
  listVaultModels,
  saveModelBytesToVault,
} from '../storage/mcrModelVault.ts';
import { openBenchmarkReportModal } from './benchmarkReportModal.ts';
import { openModelDetailModal } from './modelDetailModal.ts';
import { showNativeToast } from './updateModal.ts';

const SVG_UPLOAD = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtBytes(n: number): string {
  if (n <= 0) return '0 MB';
  return `${(n / 1e6).toFixed(1)} MB`;
}

export interface ModelStatusInfo {
  entry: McrModelCatalogEntry;
  ready: boolean;
  sourceLabel: string;
  publicFileSizes: Map<string, number>;
}

export async function inspectAllModelStatuses(): Promise<ModelStatusInfo[]> {
  const vaultList = await listVaultModels();
  const vaultKeys = new Set(vaultList.map((v) => v.key));
  const publicCache = new Map<string, { ok: boolean; sizeBytes: number }>();

  // Pre-collect every unique model file not yet in local vault and probe in parallel
  const missingPublicFiles = new Set<string>();
  for (const entry of MCR_MODEL_CATALOG) {
    if (entry.engine === 'heuristic' || entry.engine === 'botzone_bridge') continue;
    for (let i = 0; i < entry.localFiles.length; i++) {
      const f = entry.localFiles[i];
      const remoteName = entry.remoteUrls?.[i]?.split('/').pop();
      if (!vaultKeys.has(f) && !(remoteName && vaultKeys.has(remoteName))) {
        missingPublicFiles.add(f);
      }
    }
  }

  await Promise.all(
    Array.from(missingPublicFiles).map(async (fileName) => {
      publicCache.set(fileName, await checkPublicModelExists(fileName));
    }),
  );

  const results: ModelStatusInfo[] = [];
  for (const entry of MCR_MODEL_CATALOG) {
    const publicFileSizes = new Map<string, number>();
    if (entry.engine === 'heuristic') {
      results.push({ entry, ready: true, sourceLabel: '연습 대국 전용 · 코칭/복기 불가', publicFileSizes });
      continue;
    }
    if (entry.engine === 'botzone_bridge') {
      results.push({ entry, ready: true, sourceLabel: '외부 서버 필요 (미연결 시 전술봇)', publicFileSizes });
      continue;
    }

    let allReady = entry.localFiles.length > 0;
    let fromVaultCount = 0;
    let fromPublicCount = 0;

    for (let i = 0; i < entry.localFiles.length; i++) {
      const f = entry.localFiles[i];
      const remoteName = entry.remoteUrls?.[i]?.split('/').pop();
      if (vaultKeys.has(f) || (remoteName && vaultKeys.has(remoteName))) {
        fromVaultCount++;
      } else {
        const pub = publicCache.get(f) ?? { ok: false, sizeBytes: 0 };
        if (pub.ok) {
          fromPublicCount++;
          publicFileSizes.set(f, pub.sizeBytes);
        } else {
          allReady = false;
        }
      }
    }

    const sourceLabel = allReady
      ? fromVaultCount > 0 && fromPublicCount === 0
        ? isNativeApp()
          ? '기기 설치 완료'
          : '브라우저 설치 완료'
        : '바로 대국 가능'
      : entry.remoteUrls?.length
        ? '설치 필요 · 원클릭 다운로드'
        : '선택 설치 · 파일 등록 필요';

    results.push({ entry, ready: allReady, sourceLabel, publicFileSizes });
  }
  return results;
}

export interface ModelsViewOptions {
  embeddedInSettings?: boolean;
  onChanged?: () => void;
  onModelsCleared?: () => void;
}

export async function renderModelsView(
  container: HTMLElement,
  onChangedOrOpts?: (() => void) | ModelsViewOptions,
): Promise<void> {
  const opts: ModelsViewOptions =
    typeof onChangedOrOpts === 'function' ? { onChanged: onChangedOrOpts } : (onChangedOrOpts ?? {});
  const onChanged = opts.onChanged;
  container.innerHTML = `<div class="mp-loading">내 기기에 준비된 AI 모델을 확인하고 있어요...</div>`;
  const [statuses, vaultFiles] = await Promise.all([inspectAllModelStatuses(), listVaultModels()]);
  const vaultKeys = new Set(vaultFiles.map((v) => v.key));

  const uniquePublicFiles = new Map<string, number>();
  for (const s of statuses) {
    for (const [fn, sz] of s.publicFileSizes.entries()) {
      uniquePublicFiles.set(fn, sz);
    }
  }
  const totalPublicBytes = Array.from(uniquePublicFiles.values()).reduce((sum, sz) => sum + sz, 0);
  const totalVaultBytes = vaultFiles.reduce((s, v) => s + v.sizeBytes, 0);
  const readyNeuralCount = statuses.filter(
    (s) => s.ready && s.entry.engine !== 'heuristic' && s.entry.engine !== 'botzone_bridge',
  ).length;
  const totalNeuralCount = statuses.filter(
    (s) => s.entry.engine !== 'heuristic' && s.entry.engine !== 'botzone_bridge',
  ).length;

  const customModels = vaultFiles.filter((v) => v.customModelId);
  const bridgeUrl = getBotzoneBridgeUrl();

  const starterStatus = statuses.find((s) => s.entry.id === 'hzl-rlv6-m250');
  const missingDownloadable = statuses.filter(
    (s) =>
      !s.ready &&
      s.entry.engine !== 'heuristic' &&
      s.entry.engine !== 'botzone_bridge' &&
      (s.entry.remoteUrls?.length ?? 0) > 0,
  );
  const missingDownloadBytes = missingDownloadable.reduce((sum, s) => sum + s.entry.sizeBytes, 0);
  const needsStarterDownload = readyNeuralCount === 0 || Boolean(starterStatus && !starterStatus.ready);
  let pendingUploadFile: File | null = null;

  const nativeInfo = getNativeAppInfo();
  const accelLine = nativeInfo
    ? `네이티브 온디바이스 가속 · ⚡ ${nativeInfo.providerLabel} · 로컬 디스크 직접 로드`
    : '브라우저 온디바이스 추론 · WASM SIMD · ONNX 및 OPFS 로컬 보관함';

  container.innerHTML = `
    <div class="mp-page ${opts.embeddedInSettings ? 'is-embedded-settings' : ''}">
      <div class="mp-page-head">
        <div>
          <h2>로컬 AI 모델 보관함</h2>
          <p class="mp-sub">모든 AI가 내 기기 안에서 직접 생각하며 둬요. 인터넷이나 서버 없이도 난이도와 기풍이 다른 AI를 자유롭게 조합할 수 있어요.</p>
          <p class="mp-tech-sub">${esc(accelLine)}</p>
        </div>
        <div class="mp-stat-group">
          <div class="mp-stat-pill">준비된 딥러닝 AI <b>${readyNeuralCount}/${totalNeuralCount}종</b> · ${fmtBytes(totalPublicBytes + totalVaultBytes)}</div>
          ${totalVaultBytes > 0 ? `<div class="mp-stat-pill">다운로드 보관함 <b>${vaultFiles.length}파일 · ${fmtBytes(totalVaultBytes)}</b></div>` : ''}
          <button type="button" class="mp-btn mp-btn-sm mp-btn-primary" id="models-open-benchmark">10만국 실측 벤치마크 보기</button>
          ${vaultFiles.length > 0 ? `<button type="button" class="mp-btn mp-btn-sm mp-btn-danger" id="models-clear-all-vault">다운받은 모델 전부 삭제</button>` : ''}
        </div>
      </div>

      <div class="mp-guide-banner ${readyNeuralCount === 0 ? 'is-warn' : 'is-ok'}">
        <div class="gb-copy">
          ${
            readyNeuralCount === 0
              ? `<strong>먼저 딥러닝 AI 모델을 다운로드해 주세요</strong>
                 <p>실전 대국과 실시간 코칭, 패보 복기에는 딥러닝 모델이 필요합니다. 10만국 1위 기본 추천 코치 <b>HZL-RLV6 · 93.4 MB</b>부터 내려받아 시작해 보세요.</p>`
              : `<strong>딥러닝 AI ${readyNeuralCount}종이 준비돼 있습니다</strong>
                 <p>로비에서 원하는 AI 묶음을 골라 대국하고, 실시간 코칭과 패보 복기에도 바로 쓸 수 있습니다. 초급·중급 규칙 봇은 연습 대국 전용입니다.</p>`
          }
          <div class="gb-tech">일괄 준비 명령어: <code>npm run prepare:models</code> · 지원 형식: <code>.onnx</code> · <code>.npz</code></div>
        </div>
        <div class="gb-actions">
          ${
            missingDownloadable.length > 0
              ? `<button class="mp-btn mp-btn-primary" id="gb-dl-all">⬇ 전체 딥러닝 AI 한꺼번에 받기 (${missingDownloadable.length}종 · ${fmtBytes(missingDownloadBytes)})</button>`
              : ''
          }
          ${
            needsStarterDownload && missingDownloadable.length !== 1
              ? `<button class="mp-btn" id="gb-quick-dl" data-id="hzl-rlv6-m250">추천 코치 HZL-RLV6만 받기 · 93.4 MB</button>`
              : ''
          }
          <button class="mp-btn" id="gb-copy-cli">설치 명령어 복사</button>
        </div>
      </div>
      <div class="mp-dl-all-bar" id="gb-dl-all-bar" hidden>
        <div class="mp-dl-progress-track"><div class="mp-dl-progress-fill" id="gb-dl-all-fill" style="width:2%"></div></div>
        <div class="mp-dl-status" id="gb-dl-all-txt">준비 중...</div>
      </div>

      <div class="mp-card-grid">
        ${statuses
          .map(({ entry, ready, sourceLabel }) => {
            const canDownload = !ready && (entry.remoteUrls?.length ?? 0) > 0;
            const hasVaultFiles =
              entry.engine !== 'heuristic' &&
              entry.engine !== 'botzone_bridge' &&
              entry.localFiles.some((f, idx) => {
                const rn = entry.remoteUrls?.[idx]?.split('/').pop();
                return vaultKeys.has(f) || (rn ? vaultKeys.has(rn) : false);
              });
            return `
            <div class="mp-model-card ${ready ? 'is-ready' : ''}" style="--tier-accent:${entry.accentColor}">
              <div class="mc-top">
                <span class="mc-tier" style="--accent:${entry.accentColor}">${esc(entry.tier)}</span>
                <span class="mc-status ${ready ? 'ok' : 'pending'}">${esc(sourceLabel)}</span>
              </div>
              <h3 class="mc-name">${esc(entry.name)}</h3>
              <div class="mc-meta">
                <span>${esc(entry.styleTag)}</span> ·
                <span>${esc(entry.sizeLabel)}</span> ·
                <span>${esc(entry.license)}</span>
              </div>
              <p class="mc-friendly">${esc(entry.friendlyDesc)}</p>
              <div class="mc-tech">
                <span class="mc-tech-badge">기술 정보</span>
                <span>${esc(entry.techSpec)}</span>
              </div>
              ${!ready && entry.installHint ? `<div class="mc-install-note">${esc(entry.installHint)}</div>` : ''}
              <div class="mc-foot">
                <span class="mc-repo">${esc(entry.sourceRepo)}</span>
                <div class="mc-foot-acts">
                  <button type="button" class="mp-btn mp-btn-sm mc-detail-btn" data-detail-id="${esc(entry.id)}">상세 설명</button>
                  ${
                    hasVaultFiles
                      ? `<button type="button" class="mp-btn mp-btn-sm mc-del-model-btn" data-del-id="${esc(entry.id)}" title="이 모델의 다운로드 파일 삭제">삭제</button>`
                      : ''
                  }
                  ${
                    canDownload
                      ? `<button class="mp-btn mp-btn-primary mp-btn-sm mc-dl-btn" data-id="${esc(entry.id)}">바로 다운로드</button>`
                      : ready
                        ? `<span class="mc-ready-tag">${entry.engine === 'heuristic' ? '연습 대국 전용' : entry.engine === 'botzone_bridge' ? '외부 서버 필요' : '✓ 바로 대국 가능'}</span>`
                        : `<button class="mp-btn mp-btn-sm mc-jump-upload">파일 직접 등록</button>`
                  }
                </div>
              </div>
              <div class="mc-progress" data-prog="${esc(entry.id)}" hidden></div>
            </div>`;
          })
          .join('')}
      </div>

      <div class="mp-split-row">
        <section class="mp-panel" id="custom-upload-panel">
          <h3>내 AI 파일 직접 등록하기</h3>
          <p class="mp-sub">가지고 있는 국표 마작 AI 파일을 끌어다 놓으면 브라우저에 안전하게 저장돼 바로 대국할 수 있어요.</p>
          <p class="mp-tech-sub">지원 형식: <code>.onnx</code> 또는 Hugging Face <code>ResFused .npz</code> · 외부 전송 없이 내 기기 OPFS 저장</p>

          <div class="mp-dropzone" id="mp-dropzone" tabindex="0" role="button">
            <div class="mp-dz-icon">${SVG_UPLOAD}</div>
            <div class="mp-dz-title" id="mp-dz-title">AI 모델 파일을 여기에 끌어다 놓거나 눌러서 선택해 주세요</div>
            <div class="mp-dz-sub">지원 파일: .onnx · .npz</div>
            <input type="file" id="custom-file-input" accept=".onnx,.npz" hidden />
          </div>

          <div class="mp-form-row" style="margin-top:12px">
            <label>AI 구조 선택
              <select id="custom-engine-sel" class="mp-select">
                <option value="resfused38">ResFused 38×4×9 · kdens / aug / fieldclone</option>
                <option value="arthals60">Zashiki 60×4×9 + 117차원 · 원조 Bot(Easy) ResNet20</option>
                <option value="mars_token">Mars Token-Transformer V2</option>
              </select>
            </label>
            <label>대국에 표시할 이름
              <input id="custom-name-input" class="mp-input" placeholder="예: 나만의 국표 AI" />
            </label>
          </div>
          <div class="mp-upload-actions">
            <button type="button" class="mp-btn" id="custom-pick-btn">파일 선택</button>
            <button type="button" class="mp-btn mp-btn-primary" id="custom-upload-btn">보관함에 등록하기</button>
          </div>
          <div id="custom-upload-msg" class="mp-hint-line"></div>
          ${
            customModels.length > 0
              ? `<div class="mp-vault-list">
                  ${customModels
                    .map(
                      (m: StoredModelFileMeta) => `
                    <div class="mp-vault-item">
                      <span><b>${esc(m.customName || m.fileName)}</b> · ${esc(m.customEngine)} · ${fmtBytes(m.sizeBytes)}</span>
                      <button class="mp-btn mp-btn-sm mp-btn-danger vault-del-btn" data-key="${esc(m.key)}">삭제</button>
                    </div>`,
                    )
                    .join('')}
                </div>`
              : ''
          }
        </section>

        <section class="mp-panel">
          <div class="mp-panel-head" style="margin-bottom:6px">
            <h3>내 컴퓨터의 AI 프로그램 연결하기</h3>
            <span class="mp-pill">개발자용 선택 기능</span>
          </div>
          <p class="mp-sub">직접 만든 파이썬 마작 AI를 파일로 변환하지 않고 바로 시험 대국해 볼 수 있어요. 일반 대국에서는 사용하지 않아도 괜찮아요.</p>
          <details class="mp-dev-fold">
            <summary>연결 방법 및 주소 설정 열기</summary>
            <p class="mp-tech-sub" style="margin-top:8px">터미널에서 <code>python3 tools/botzone-bridge/server.py</code>를 실행한 뒤 아래 주소를 확인해 주세요.</p>
            <div class="mp-upload-row">
              <input id="bridge-url-input" class="mp-input" value="${esc(bridgeUrl)}" placeholder="http://localhost:8765" />
              <button class="mp-btn" id="bridge-test-btn">연결 확인</button>
            </div>
            <div id="bridge-status-msg" class="mp-hint-line"></div>
          </details>
        </section>
      </div>
    </div>
  `;

  const triggerDownload = async (id: string, btn: HTMLButtonElement) => {
    const entry = MCR_MODEL_CATALOG.find((m) => m.id === id);
    if (!entry) return;
    const progEl = container.querySelector<HTMLElement>(`[data-prog="${id}"]`);
    btn.disabled = true;
    btn.textContent = '내려받는 중...';
    if (progEl) {
      progEl.hidden = false;
      progEl.textContent = '모델 서버에 연결하고 있어요...';
    }
    try {
      await downloadRemoteModelToVault(entry, (loaded, total, fi, fc) => {
        if (progEl) {
          const pct = total > 0 ? Math.min(100, Math.round((loaded * 100) / total)) : 0;
          progEl.textContent = `파일 ${fi}/${fc} · ${fmtBytes(loaded)} / ${fmtBytes(total)} · ${pct}%`;
        }
      });
      onChanged?.();
      await renderModelsView(container, opts);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '다시 시도';
      if (progEl) progEl.textContent = `내려받지 못했어요: ${err instanceof Error ? err.message : String(err)}`;
    }
  };

  container.querySelector('#models-open-benchmark')?.addEventListener('click', () => {
    openBenchmarkReportModal('standings');
  });

  container.querySelector('#models-clear-all-vault')?.addEventListener('click', async () => {
    if (
      !window.confirm(
        `다운로드된 AI 모델 ${vaultFiles.length}개 파일(${fmtBytes(totalVaultBytes)})을 기기에서 모두 삭제할까요?\n(언제든 다시 내려받을 수 있어요.)`,
      )
    ) {
      return;
    }
    const res = await clearAllVaultModels();
    opts.onModelsCleared?.();
    onChanged?.();
    showNativeToast(`다운로드된 AI 모델 ${res.deletedCount}개(${fmtBytes(res.freedBytes)})를 모두 삭제했어요.`);
    await renderModelsView(container, opts);
  });

  container.querySelectorAll<HTMLButtonElement>('.mc-del-model-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const entry = MCR_MODEL_CATALOG.find((m) => m.id === btn.dataset.delId);
      if (!entry) return;
      if (!window.confirm(`${entry.name} 모델 파일을 기기에서 삭제할까요?`)) return;
      for (let i = 0; i < entry.localFiles.length; i++) {
        await deleteVaultModel(entry.localFiles[i]);
        const rn = entry.remoteUrls?.[i]?.split('/').pop();
        if (rn && rn !== entry.localFiles[i]) await deleteVaultModel(rn);
      }
      opts.onModelsCleared?.();
      onChanged?.();
      showNativeToast(`${entry.shortName} 모델 파일을 삭제했어요.`);
      await renderModelsView(container, opts);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('.mc-detail-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.detailId) openModelDetailModal(btn.dataset.detailId);
    });
  });
  container.querySelectorAll<HTMLButtonElement>('.mc-dl-btn').forEach((btn) => {
    btn.addEventListener('click', () => void triggerDownload(btn.dataset.id!, btn));
  });
  container.querySelector<HTMLButtonElement>('#gb-dl-all')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const barWrap = container.querySelector<HTMLElement>('#gb-dl-all-bar');
    const barFill = container.querySelector<HTMLElement>('#gb-dl-all-fill');
    const barTxt = container.querySelector<HTMLElement>('#gb-dl-all-txt');
    btn.disabled = true;
    btn.textContent = '전체 모델 내려받는 중...';
    if (barWrap) barWrap.hidden = false;

    const totalAll = Math.max(1, missingDownloadBytes);
    let doneBytes = 0;
    try {
      for (let i = 0; i < missingDownloadable.length; i++) {
        const entry = missingDownloadable[i].entry;
        const cardProg = container.querySelector<HTMLElement>(`[data-prog="${entry.id}"]`);
        if (cardProg) {
          cardProg.hidden = false;
          cardProg.textContent = '대기 중...';
        }
        if (barTxt) {
          barTxt.textContent = `[${i + 1}/${missingDownloadable.length}] ${entry.name} 연결 중...`;
        }
        await downloadRemoteModelToVault(entry, (loaded, total, fi, fc) => {
          const modelTot = Math.max(1, total || entry.sizeBytes);
          const frac = Math.min(1, loaded / modelTot);
          const overallPct = Math.min(99, Math.round(((doneBytes + frac * Math.max(1, entry.sizeBytes)) / totalAll) * 100));
          const fileTag = fc > 1 ? ` (파일 ${fi}/${fc})` : '';
          const line = `[${i + 1}/${missingDownloadable.length}] ${entry.name}${fileTag} · ${fmtBytes(loaded)} / ${fmtBytes(modelTot)} (${Math.round(frac * 100)}%)`;
          if (barFill) barFill.style.width = `${Math.max(2, overallPct)}%`;
          if (barTxt) barTxt.textContent = `${line} · 전체 ${overallPct}%`;
          if (cardProg) cardProg.textContent = `파일 ${fi}/${fc} · ${fmtBytes(loaded)} / ${fmtBytes(modelTot)} · ${Math.round(frac * 100)}%`;
        });
        doneBytes += Math.max(1, entry.sizeBytes);
      }
      if (barFill) barFill.style.width = '100%';
      if (barTxt) barTxt.textContent = '모든 딥러닝 AI 모델 다운로드가 완료됐어요!';
      onChanged?.();
      await renderModelsView(container, opts);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '전체 다운로드 다시 시도';
      if (barTxt) barTxt.textContent = `내려받지 못했어요: ${err instanceof Error ? err.message : String(err)}`;
    }
  });
  container.querySelector<HTMLButtonElement>('#gb-quick-dl')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    void triggerDownload(btn.dataset.id!, btn);
  });
  container.querySelector<HTMLButtonElement>('#gb-copy-cli')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    try {
      await navigator.clipboard.writeText('npm run prepare:models');
      btn.textContent = '복사 완료';
      setTimeout(() => {
        btn.textContent = '설치 명령어 복사';
      }, 1800);
    } catch {
      btn.textContent = 'npm run prepare:models';
    }
  });
  container.querySelectorAll<HTMLButtonElement>('.mc-jump-upload').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelector('#custom-upload-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  // Sleek drag & drop + custom file picker wiring
  const dropzone = container.querySelector<HTMLElement>('#mp-dropzone');
  const dzTitle = container.querySelector<HTMLElement>('#mp-dz-title');
  const fileInput = container.querySelector<HTMLInputElement>('#custom-file-input');
  const nameInput = container.querySelector<HTMLInputElement>('#custom-name-input');
  const engSel = container.querySelector<HTMLSelectElement>('#custom-engine-sel');
  const msgEl = container.querySelector<HTMLElement>('#custom-upload-msg');

  const acceptFile = (file: File | null | undefined) => {
    if (!file) return;
    pendingUploadFile = file;
    if (dzTitle) dzTitle.textContent = `선택된 파일: ${file.name} (${fmtBytes(file.size)})`;
    dropzone?.classList.add('has-file');
    if (nameInput && !nameInput.value.trim()) {
      nameInput.value = file.name.replace(/\.(onnx|npz)$/i, '');
    }
    if (msgEl) msgEl.textContent = '';
  };

  dropzone?.addEventListener('click', () => fileInput?.click());
  dropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput?.click();
    }
  });
  dropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    acceptFile(e.dataTransfer?.files?.[0]);
  });

  container.querySelector('#custom-pick-btn')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', () => acceptFile(fileInput.files?.[0]));

  container.querySelector('#custom-upload-btn')?.addEventListener('click', async () => {
    const file = pendingUploadFile ?? fileInput?.files?.[0];
    if (!file) {
      if (msgEl) msgEl.textContent = '먼저 .onnx 또는 .npz 파일을 선택하거나 끌어다 놓아 주세요.';
      return;
    }
    if (msgEl) msgEl.textContent = '브라우저 보관함에 저장하고 있어요...';
    const bytes = new Uint8Array(await file.arrayBuffer());
    const customId = `custom:${Date.now()}`;
    await saveModelBytesToVault(customId, file.name, bytes, {
      customModelId: customId,
      customName: nameInput?.value.trim() || file.name,
      customEngine: (engSel?.value as McrAiEngineKind) || 'resfused38',
    });
    onChanged?.();
    await renderModelsView(container, opts);
  });

  container.querySelectorAll<HTMLButtonElement>('.vault-del-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await deleteVaultModel(btn.dataset.key!);
      opts.onModelsCleared?.();
      onChanged?.();
      await renderModelsView(container, opts);
    });
  });

  container.querySelector('#bridge-test-btn')?.addEventListener('click', async () => {
    const inp = container.querySelector<HTMLInputElement>('#bridge-url-input');
    const msg = container.querySelector<HTMLElement>('#bridge-status-msg');
    const url = (inp?.value || 'http://localhost:8765').trim();
    setBotzoneBridgeUrl(url);
    if (msg) msg.textContent = '연결을 확인하고 있어요...';
    try {
      const r = await fetch(`${url.replace(/\/+$/, '')}/health`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      if (msg) msg.textContent = `✓ 연결됐어요 · ${JSON.stringify(d)}`;
    } catch (e) {
      if (msg) {
        msg.textContent = `연결되지 않았어요 · 내 PC에서 브리지 서버가 실행 중인지 확인해 주세요 (${e instanceof Error ? e.message : String(e)})`;
      }
    }
  });
}
