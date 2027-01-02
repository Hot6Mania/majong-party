#!/usr/bin/env node
/**
 * Main CLI Runner for 작연(雀宴) Local MCR AI Benchmark Arena (`runArena.ts`).
 *
 * Usage (via run-deep.sh on WSL or run-deep.cmd on Windows CMD):
 *   node --experimental-transform-types tools/ai-arena/src/runArena.ts --preset deep --h2h 1v3 --workers 8
 *   node --experimental-transform-types tools/ai-arena/src/runArena.ts --resume latest
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { writeArenaArtifacts } from './reportGen.ts';
import { buildArenaSchedule } from './schedule.ts';
import { buildArenaSummary } from './stats.ts';
import {
  ARENA_MODEL_MAP,
  ARENA_NEURAL_MODELS,
  type ArenaPreset,
  type DuplicateBoardResult,
  type DuplicateBoardTask,
  type H2HMode,
} from './types.ts';

interface CliArgs {
  preset: ArenaPreset;
  h2h: H2HMode;
  workers: number;
  concurrency: number;
  gpuSocket: string | null;
  checkpointEvery: number;
  seed: number;
  modelIds: string[];
  resume: string | null;
  reportOnly: string | null;
  runId: string | null;
  ffaBoardsOverride?: number;
  h2hBoardsOverride?: number;
  skipFfa: boolean;
  smoke: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const physicalGuess = Math.max(2, Math.min(10, Math.floor(os.cpus().length / 2) || 4));
  const out: CliArgs = {
    preset: 'deep',
    h2h: '1v3',
    workers: physicalGuess,
    concurrency: 1,
    gpuSocket: null,
    checkpointEvery: 500,
    seed: 20260101,
    modelIds: ARENA_NEURAL_MODELS.map((m) => m.id),
    resume: null,
    reportOnly: null,
    runId: null,
    skipFfa: false,
    smoke: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--preset') {
      const v = next();
      if (v === 'quick' || v === 'standard' || v === 'deep') out.preset = v;
    } else if (a === '--h2h') {
      const v = next();
      if (v === '1v3' || v === '2v2' || v === 'none') out.h2h = v;
    } else if (a === '--workers' || a === '-w') {
      const v = Number(next());
      if (Number.isFinite(v) && v >= 1) out.workers = Math.min(32, Math.floor(v));
    } else if (a === '--concurrency') {
      const v = Number(next());
      if (Number.isFinite(v) && v >= 1) out.concurrency = Math.min(32, Math.floor(v));
    } else if (a === '--gpu-socket') {
      out.gpuSocket = next() || null;
    } else if (a === '--checkpoint-every') {
      const v = Number(next());
      if (Number.isFinite(v) && v >= 0) out.checkpointEvery = Math.floor(v);
    } else if (a === '--seed') {
      const v = Number(next());
      if (Number.isFinite(v)) out.seed = Math.floor(v);
    } else if (a === '--models') {
      const list = next()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length >= 2) out.modelIds = list;
    } else if (a === '--resume') {
      out.resume = next() || 'latest';
    } else if (a === '--report-only') {
      out.reportOnly = next() || 'latest';
    } else if (a === '--run-id') {
      out.runId = next() || null;
    } else if (a === '--ffa-boards') {
      out.ffaBoardsOverride = Math.max(0, Number(next()) || 0);
    } else if (a === '--h2h-boards') {
      out.h2hBoardsOverride = Math.max(0, Number(next()) || 0);
    } else if (a === '--skip-ffa') {
      out.skipFfa = true;
    } else if (a === '--smoke') {
      out.smoke = true;
    } else if (a === '--help' || a === '-h') {
      console.log(`작연(雀宴) 고급 이상 ${ARENA_NEURAL_MODELS.length}종 MCR AI 로컬 아레나 CLI

사용법:
  WSL : ./tools/ai-arena/run-deep.sh [옵션]
  CMD : tools\\ai-arena\\run-deep.cmd [옵션]

주요 옵션:
  --preset quick|standard|deep   규모 프리셋 (9종 기준 quick 1,080국 · standard 4,320국 · deep 10,656국)
  --h2h 1v3|2v2|none             Stage 2 상성 방식 (기본: 1v3 양방향)
  --workers <N>                  병렬 워커 수 (기본: 물리 코어 수 ${physicalGuess})
  --resume latest|<run-id>       중단된 실행 이어달리기
  --report-only latest|<run-id>  기존 boards.jsonl로 리포트만 재생성
  --models id1,id2,...           특정 모델만 선택 실행
  --seed <정수>                  패산 마스터 시드 (기본: 20260101)
`);
      process.exit(0);
    }
  }
  return out;
}

function makeTimestampRunId(preset: ArenaPreset, h2h: H2HMode): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${preset}_${h2h}`;
}

function resolveExistingRunId(resultsRoot: string, token: string): string {
  if (token !== 'latest') return token;
  if (!fs.existsSync(resultsRoot)) {
    throw new Error(`기존 실행 기록이 없습니다: ${resultsRoot}`);
  }
  const dirs = fs
    .readdirSync(resultsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(resultsRoot, d.name, 'boards.jsonl')))
    .map((d) => d.name)
    .sort()
    .reverse();
  if (dirs.length === 0) {
    throw new Error(`이어달리기 가능한 boards.jsonl 기록을 찾지 못했습니다: ${resultsRoot}`);
  }
  return dirs[0];
}

function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}시간 ${String(m).padStart(2, '0')}분 ${String(r).padStart(2, '0')}초`;
  return `${m}분 ${String(r).padStart(2, '0')}초`;
}

/**
 * Crash-safe JSONL loader: deduplicates by `boardId` and automatically repairs/truncates
 * any torn half-written trailing line left by an abrupt power cut or forced kill.
 */
function loadExistingBoards(jsonlPath: string, repairTornLines = false): DuplicateBoardResult[] {
  if (!fs.existsSync(jsonlPath)) return [];
  const raw = fs.readFileSync(jsonlPath, 'utf8');
  const out: DuplicateBoardResult[] = [];
  const seen = new Set<string>();
  const validLines: string[] = [];
  let hadCorruptOrDup = false;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as DuplicateBoardResult;
      if (!parsed || typeof parsed.boardId !== 'string' || !Array.isArray(parsed.rounds)) {
        hadCorruptOrDup = true;
        continue;
      }
      if (seen.has(parsed.boardId)) {
        hadCorruptOrDup = true;
        continue;
      }
      seen.add(parsed.boardId);
      out.push(parsed);
      validLines.push(trimmed);
    } catch {
      hadCorruptOrDup = true;
    }
  }

  if (repairTornLines && hadCorruptOrDup) {
    const tmp = `${jsonlPath}.repaired.tmp`;
    fs.writeFileSync(tmp, validLines.length > 0 ? `${validLines.join('\n')}\n` : '', 'utf8');
    fs.renameSync(tmp, jsonlPath);
    console.log(`⚠ 비정상 종료로 손상/중복된 기록을 자동 복구했습니다 (유효 ${out.length}패산 보존).`);
  }
  return out;
}

function printInterimLeaderboard(boards: readonly DuplicateBoardResult[], modelIds: readonly string[]): void {
  const ffa = boards.filter((b) => b.stage === 'ffa');
  if (ffa.length < 7) return;
  const sums = new Map<string, { sum: number; rounds: number }>();
  for (const id of modelIds) sums.set(id, { sum: 0, rounds: 0 });
  for (const b of ffa) {
    for (const r of b.rounds) {
      for (const sm of r.seats) {
        const cur = sums.get(sm.modelId);
        if (cur) {
          cur.sum += sm.delta;
          cur.rounds++;
        }
      }
    }
  }
  const ranked = Array.from(sums.entries())
    .map(([id, v]) => ({
      abbr: ARENA_MODEL_MAP.get(id)?.abbr ?? id.slice(0, 3),
      mean: v.rounds > 0 ? v.sum / v.rounds : 0,
    }))
    .sort((a, b) => b.mean - a.mean)
    .map((x, i) => `${i + 1}.${x.abbr}(${x.mean >= 0 ? '+' : ''}${x.mean.toFixed(1)})`)
    .join(' ');
  console.log(`   [중간 FFA 서열] ${ranked}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const srcDir = path.dirname(fileURLToPath(import.meta.url));
  const arenaDir = path.resolve(srcDir, '..');
  const repoRoot = path.resolve(arenaDir, '..', '..');
  const modelsDir = path.join(repoRoot, 'public', 'models');
  const resultsRoot = path.join(arenaDir, 'results');

  // Verify model files exist locally before spinning up workers
  for (const mid of args.modelIds) {
    const spec = ARENA_MODEL_MAP.get(mid);
    if (!spec) throw new Error(`알 수 없는 모델 ID: ${mid}`);
    for (const f of spec.localFiles) {
      const full = path.join(modelsDir, f);
      if (!fs.existsSync(full)) {
        throw new Error(`로컬 모델 파일 누락: ${full}\npublic/models/ 폴더에 ONNX 파일이 있는지 확인해 주세요.`);
      }
    }
  }

  let runId: string;
  let metaPath: string;
  let outDir: string;

  if (args.reportOnly) {
    runId = resolveExistingRunId(resultsRoot, args.reportOnly);
    outDir = path.join(resultsRoot, runId);
    metaPath = path.join(outDir, 'meta.json');
    const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
    const boards = loadExistingBoards(path.join(outDir, 'boards.jsonl'));
    const report = buildArenaSummary({
      runId,
      preset: meta.preset ?? args.preset,
      h2hMode: meta.h2h ?? args.h2h,
      modelIds: meta.modelIds ?? args.modelIds,
      boards,
    });
    const written = writeArenaArtifacts(outDir, report, boards);
    console.log(`✓ 리포트 재생성 완료 (${boards.length}패산, ${report.totalRounds}국)`);
    console.log(`  - Markdown : ${written.mdPath}`);
    console.log(`  - Dashboard: ${written.htmlPath}`);
    return;
  }

  if (args.resume) {
    runId = resolveExistingRunId(resultsRoot, args.resume);
    outDir = path.join(resultsRoot, runId);
    metaPath = path.join(outDir, 'meta.json');
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      args.preset = meta.preset ?? args.preset;
      args.h2h = meta.h2h ?? args.h2h;
      args.seed = meta.seed ?? args.seed;
      args.modelIds = meta.modelIds ?? args.modelIds;
      args.ffaBoardsOverride = meta.ffaBoardsOverride;
      args.h2hBoardsOverride = meta.h2hBoardsOverride;
      args.skipFfa = Boolean(meta.skipFfa);
    }
  } else {
    runId = args.runId ?? (args.smoke ? `smoke_${Date.now()}` : makeTimestampRunId(args.preset, args.h2h));
    outDir = path.join(resultsRoot, runId);
    metaPath = path.join(outDir, 'meta.json');
  }

  fs.mkdirSync(outDir, { recursive: true });
  const boardsPath = path.join(outDir, 'boards.jsonl');

  let allTasks: DuplicateBoardTask[];
  if (args.smoke) {
    // Ultra-fast 2-board (8-round) verification using all 7 models across 1 FFA + 1 1v3 board
    allTasks = [
      {
        boardId: 'smoke-ffa-000',
        stage: 'ffa',
        deckSeed: 10001,
        roundWind: 0,
        baseLineup: [args.modelIds[0], args.modelIds[1], args.modelIds[4], args.modelIds[6]],
        rotations: [
          [args.modelIds[0], args.modelIds[1], args.modelIds[4], args.modelIds[6]],
          [args.modelIds[1], args.modelIds[4], args.modelIds[6], args.modelIds[0]],
          [args.modelIds[4], args.modelIds[6], args.modelIds[0], args.modelIds[1]],
          [args.modelIds[6], args.modelIds[0], args.modelIds[1], args.modelIds[4]],
        ],
      },
      {
        boardId: 'smoke-1v3-000',
        stage: '1v3',
        deckSeed: 10002,
        roundWind: 1,
        baseLineup: [args.modelIds[2], args.modelIds[3], args.modelIds[5], args.modelIds[3]],
        rotations: [
          [args.modelIds[2], args.modelIds[3], args.modelIds[5], args.modelIds[3]],
          [args.modelIds[3], args.modelIds[2], args.modelIds[3], args.modelIds[5]],
        ],
        focalModelId: args.modelIds[2],
        opponentModelId: args.modelIds[3],
      },
    ];
  } else {
    allTasks = buildArenaSchedule({
      modelIds: args.modelIds,
      preset: args.preset,
      h2hMode: args.h2h,
      masterSeed: args.seed,
      ffaBoardsPerCombo: args.ffaBoardsOverride,
      h2hBoardsPerUnit: args.h2hBoardsOverride,
      skipFfa: args.skipFfa,
    });
  }

  fs.writeFileSync(
    metaPath,
    JSON.stringify(
      {
        runId,
        createdAt: new Date().toISOString(),
        preset: args.preset,
        h2h: args.h2h,
        seed: args.seed,
        modelIds: args.modelIds,
        ffaBoardsOverride: args.ffaBoardsOverride,
        h2hBoardsOverride: args.h2hBoardsOverride,
        skipFfa: args.skipFfa,
      },
      null,
      2,
    ),
    'utf8',
  );

  const existingBoards = loadExistingBoards(boardsPath, true);
  const doneIds = new Set(existingBoards.map((b) => b.boardId));
  const pendingTasks = allTasks.filter((t) => !doneIds.has(t.boardId));
  const workerConcurrency = args.gpuSocket ? Math.max(1, args.concurrency) : 1;

  const totalRoundsPlanned = allTasks.reduce((s, t) => s + t.rotations.length, 0);
  const doneRoundsInit = existingBoards.reduce((s, b) => s + b.rounds.length, 0);

  console.log('========================================================================');
  console.log(` 작연(雀宴) 고급 이상 ${args.modelIds.length}종 MCR AI 로컬 벤치마크 아레나`);
  console.log('========================================================================');
  console.log(` • Run ID     : ${runId}`);
  console.log(` • 참가 AI    : ${args.modelIds.map((id) => ARENA_MODEL_MAP.get(id)?.shortName ?? id).join(', ')}`);
  console.log(
    ` • 추론 백엔드: ${
      args.gpuSocket
        ? `GPU 배치 서버 (${args.workers}워커 × 동시 ${workerConcurrency}보드 × 4회전)`
        : `CPU ONNX (${args.workers}워커)`
    }`,
  );
  console.log(` • 프리셋     : ${args.preset} · Stage 2 상성: ${args.h2h} · 체크포인트 주기: ${args.checkpointEvery}패산`);
  console.log(
    ` • 전체 규모  : ${allTasks.length.toLocaleString()} 복식 패산 (${totalRoundsPlanned.toLocaleString()}국)` +
      (existingBoards.length > 0 ? ` — 기존 완료 ${existingBoards.length.toLocaleString()}패산(${doneRoundsInit.toLocaleString()}국) 이어달리기` : ''),
  );
  console.log(` • 결과 폴더  : ${outDir}`);
  console.log('------------------------------------------------------------------------');

  const allResults: DuplicateBoardResult[] = [...existingBoards];
  let aborted = false;

  if (pendingTasks.length > 0) {
    const workerCount = Math.min(args.workers, pendingTasks.length);
    const workerScript = path.join(srcDir, 'boardWorker.ts');
    console.log(
      args.gpuSocket
        ? `GPU 워커 ${workerCount}개 소켓 연결 중 (${args.gpuSocket})…`
        : `워커 ${workerCount}개에 ${args.modelIds.length}종 ONNX 모델 사전 로딩 중…`,
    );

    const boardsFd = fs.openSync(boardsPath, 'a');
    const workers: Worker[] = [];
    const inFlightByWorker = new Map<Worker, number>();
    let taskCursor = 0;
    let sessionBoardsDone = 0;
    let sessionRoundsDone = 0;
    let lastCheckpointBoards = existingBoards.length;
    const tRunStart = performance.now();

    const onSignal = (sigName: string) => {
      if (aborted) process.exit(1);
      aborted = true;
      console.log(`\n⚠ 중단 신호(${sigName}) 감지 — 디스크 동기화 및 중간 리포트 저장 후 안전 종료합니다…`);
      console.log(`  이어달리기 명령: --resume ${runId}`);
      try {
        fs.fsyncSync(boardsFd);
      } catch {
        // ignore
      }
      for (const w of workers) {
        try {
          w.postMessage({ type: 'shutdown' });
          void w.terminate();
        } catch {
          // ignore
        }
      }
    };
    const onSigInt = () => onSignal('SIGINT');
    const onSigTerm = () => onSignal('SIGTERM');
    const onSigHup = () => onSignal('SIGHUP');
    process.on('SIGINT', onSigInt);
    process.on('SIGTERM', onSigTerm);
    process.on('SIGHUP', onSigHup);

    await new Promise<void>((resolve, reject) => {
      let readyCount = 0;
      let finishedWorkers = 0;
      let fatalErr: Error | null = null;

      const fillWorker = (w: Worker) => {
        if (aborted || fatalErr) {
          if ((inFlightByWorker.get(w) ?? 0) === 0) {
            w.postMessage({ type: 'shutdown' });
          }
          return;
        }
        while ((inFlightByWorker.get(w) ?? 0) < workerConcurrency && taskCursor < pendingTasks.length) {
          const task = pendingTasks[taskCursor++];
          inFlightByWorker.set(w, (inFlightByWorker.get(w) ?? 0) + 1);
          w.postMessage({ type: 'run', task });
        }
        if ((inFlightByWorker.get(w) ?? 0) === 0 && taskCursor >= pendingTasks.length) {
          w.postMessage({ type: 'shutdown' });
        }
      };

      for (let wi = 0; wi < workerCount; wi++) {
        const w = new Worker(workerScript, {
          workerData: {
            modelsDir,
            modelIds: args.modelIds,
            intraThreads: 1,
            gpuSocketPath: args.gpuSocket ?? undefined,
          },
          execArgv: ['--experimental-transform-types'],
        });
        workers.push(w);
        inFlightByWorker.set(w, 0);

        w.on('message', (msg: { type: string; result?: DuplicateBoardResult; error?: string; boardId?: string }) => {
          if (msg.type === 'ready') {
            readyCount++;
            if (readyCount === workerCount) {
              console.log(`✓ 워커 ${workerCount}개 준비 완료! 대국 시작…\n`);
              for (const wk of workers) fillWorker(wk);
            }
          } else if (msg.type === 'result' && msg.result) {
            inFlightByWorker.set(w, Math.max(0, (inFlightByWorker.get(w) ?? 1) - 1));
            const res = msg.result;
            allResults.push(res);
            fs.writeSync(boardsFd, `${JSON.stringify(res)}\n`, undefined, 'utf8');
            sessionBoardsDone++;
            sessionRoundsDone += res.rounds.length;
            if (sessionBoardsDone % 10 === 0) {
              fs.fsyncSync(boardsFd);
            }

            const totalDoneBoards = existingBoards.length + sessionBoardsDone;
            const totalDoneRounds = doneRoundsInit + sessionRoundsDone;
            const elapsedSec = (performance.now() - tRunStart) / 1000;
            const roundsPerMin = elapsedSec > 0.5 ? (sessionRoundsDone / elapsedSec) * 60 : 0;
            const remRounds = Math.max(0, totalRoundsPlanned - totalDoneRounds);
            const etaSec = roundsPerMin > 1 ? (remRounds / roundsPerMin) * 60 : NaN;
            const pct = ((totalDoneBoards / allTasks.length) * 100).toFixed(1);

            const printStep = allTasks.length >= 5000 ? 25 : Math.max(1, Math.min(10, Math.floor(allTasks.length / 40)));
            const shouldPrint =
              sessionBoardsDone <= 4 ||
              sessionBoardsDone % printStep === 0 ||
              totalDoneBoards === allTasks.length;

            if (shouldPrint) {
              console.log(
                `[${pct.padStart(5)}%] ${totalDoneBoards.toLocaleString()}/${allTasks.length.toLocaleString()} 패산 (${totalDoneRounds.toLocaleString()}/${totalRoundsPlanned.toLocaleString()}국) · ${res.stage.toUpperCase()} · ${roundsPerMin.toFixed(0)}국/분 · 경과 ${fmtDuration(elapsedSec)} · 남은시간 ${fmtDuration(etaSec)}`,
              );
              if (sessionBoardsDone % (printStep * 5) === 0) {
                printInterimLeaderboard(allResults, args.modelIds);
              }
            }

            // Periodic crash-safe interim checkpoint report for large runs
            if (
              args.checkpointEvery > 0 &&
              totalDoneBoards - lastCheckpointBoards >= args.checkpointEvery &&
              totalDoneBoards < allTasks.length
            ) {
              lastCheckpointBoards = totalDoneBoards;
              fs.fsyncSync(boardsFd);
              try {
                const interim = buildArenaSummary({
                  runId,
                  preset: args.preset,
                  h2hMode: args.h2h,
                  modelIds: args.modelIds,
                  boards: allResults,
                  bootstrapIters: 800,
                });
                writeArenaArtifacts(outDir, interim, allResults);
                console.log(`   💾 중간 체크포인트 리포트 자동 저장 완료 (${totalDoneBoards.toLocaleString()}패산 / ${totalDoneRounds.toLocaleString()}국)`);
              } catch {
                // Non-fatal; raw boards.jsonl is already safely fsynced
              }
            }

            fillWorker(w);
          } else if (msg.type === 'fatal' || msg.type === 'error') {
            fatalErr = new Error(`[Worker ${wi}] ${msg.boardId ?? 'init'}: ${msg.error}`);
            aborted = true;
            for (const wk of workers) void wk.terminate();
            reject(fatalErr);
          }
        });

        w.on('error', (err) => {
          if (!aborted) {
            fatalErr = err;
            aborted = true;
            for (const wk of workers) void wk.terminate();
            reject(err);
          }
        });

        w.on('exit', () => {
          finishedWorkers++;
          if (finishedWorkers >= workerCount && !fatalErr) {
            resolve();
          }
        });
      }
    });

    try {
      fs.fsyncSync(boardsFd);
      fs.closeSync(boardsFd);
    } catch {
      // ignore
    }
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    process.off('SIGHUP', onSigHup);
  }

  console.log('\n통계 집계 · Plackett-Luce Elo · Bootstrap 95% CI 계산 중…');
  const report = buildArenaSummary({
    runId,
    preset: args.preset,
    h2hMode: args.h2h,
    modelIds: args.modelIds,
    boards: allResults,
    bootstrapIters: args.smoke ? 200 : 4000,
  });
  const written = writeArenaArtifacts(outDir, report, allResults);

  console.log('\n========================================================================');
  console.log(aborted ? ' 중간 리포트 저장 완료 (이어달리기 가능)' : ' ✓ 벤치마크 완료! 종합 서열 요약');
  console.log('========================================================================');
  report.standings.forEach((s, idx) => {
    const ci = s.netPtsPerRound;
    const mpBit =
      s.fullMatchCount > 0
        ? `일장전 ${s.fullMatchAvgMp.mean.toFixed(2)}MP(1위 ${(s.fullMatchRankRates[0] * 100).toFixed(0)}%) | `
        : '';
    console.log(
      ` ${idx + 1}위  ${s.shortName.padEnd(11)} | ${mpBit}Elo ${String(Math.round(s.elo)).padStart(4)} | 국당 ${
        (ci.mean >= 0 ? '+' : '') + ci.mean.toFixed(2)
      }점 [${ci.ciLow.toFixed(2)}, ${ci.ciHigh.toFixed(2)}]`,
    );
  });
  console.log('------------------------------------------------------------------------');
  console.log(` • 마크다운 리포트 : ${written.mdPath}`);
  console.log(` • HTML 대시보드   : ${written.htmlPath}`);
  console.log(` • 원본 JSON 요약  : ${written.jsonPath}`);
  console.log(` • 하이라이트 패보 : ${written.highlightCount}국 (${path.join(outDir, 'highlights')})`);
  if (aborted) {
    console.log(` • 이어달리기      : --resume ${runId}`);
  }
  console.log('========================================================================');
}

main().catch((err) => {
  console.error('\n[AI Arena 오류]', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
