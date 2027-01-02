#!/usr/bin/env node
/**
 * Lossless Multi-Run Merger for 작연 AI Arena (`mergeRuns.ts`).
 *
 * Combines 2+ completed or partial arena result directories sharing the same model lineup
 * (e.g., `finals_top5_20270102` + `finals_top5_100k`), deduplicating by `(stage, deckSeed, baseLineup)`
 * so zero boards are ever double-counted, and generates a unified `summary.json`, `report.md`,
 * and `dashboard.html`.
 *
 * Usage:
 *   node --experimental-transform-types tools/ai-arena/src/mergeRuns.ts \
 *     --out finals_top5_merged finals_top5_20270102 finals_top5_100k
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeArenaArtifacts } from './reportGen.ts';
import { buildArenaSummary } from './stats.ts';
import type { ArenaPreset, DuplicateBoardResult, H2HMode } from './types.ts';

function readJsonlSafe(filePath: string): DuplicateBoardResult[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const out: DuplicateBoardResult[] = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const parsed = JSON.parse(t) as DuplicateBoardResult;
      if (parsed && typeof parsed.boardId === 'string' && Array.isArray(parsed.rounds)) {
        out.push(parsed);
      }
    } catch {
      // Ignore torn trailing line
    }
  }
  return out;
}

function main(): void {
  const argv = process.argv.slice(2);
  let outName = 'finals_top5_merged';
  const inputTokens: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' || argv[i] === '-o') {
      outName = argv[++i] || outName;
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('사용법: node --experimental-transform-types tools/ai-arena/src/mergeRuns.ts --out <출력폴더명> <run1> <run2> ...');
      process.exit(0);
    } else {
      inputTokens.push(argv[i]);
    }
  }

  if (inputTokens.length < 1) {
    console.error('[오류] 합칠 결과 폴더를 1개 이상 지정해 주세요.');
    process.exit(1);
  }

  const srcDir = path.dirname(fileURLToPath(import.meta.url));
  const resultsRoot = path.resolve(srcDir, '..', 'results');

  let modelIds: string[] | null = null;
  let preset: ArenaPreset = 'deep';
  let h2hMode: H2HMode = '1v3';
  const mergedBoards: DuplicateBoardResult[] = [];
  const seenKeys = new Set<string>();
  let skippedDupes = 0;

  for (let ri = 0; ri < inputTokens.length; ri++) {
    const tok = inputTokens[ri];
    const dir = path.isAbsolute(tok) ? tok : path.join(resultsRoot, tok);
    const metaPath = path.join(dir, 'meta.json');
    const boardsPath = path.join(dir, 'boards.jsonl');
    if (!fs.existsSync(boardsPath)) {
      console.warn(`[건너뜀] boards.jsonl 없음: ${dir}`);
      continue;
    }

    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (!modelIds && Array.isArray(meta.modelIds)) {
        modelIds = meta.modelIds;
      } else if (modelIds && Array.isArray(meta.modelIds)) {
        const a = [...modelIds].sort().join(',');
        const b = [...meta.modelIds].sort().join(',');
        if (a !== b) {
          throw new Error(`참가 모델 구성이 다른 실행은 합칠 수 없습니다: ${a} vs ${b}`);
        }
      }
      if (meta.preset) preset = meta.preset;
      if (meta.h2h) h2hMode = meta.h2h;
    }

    const boards = readJsonlSafe(boardsPath);
    let added = 0;
    for (const b of boards) {
      const key = `${b.stage}::${b.deckSeed}::${b.baseLineup.join(',')}`;
      if (seenKeys.has(key)) {
        skippedDupes++;
        continue;
      }
      seenKeys.add(key);
      mergedBoards.push({
        ...b,
        boardId: `m${ri}-${b.boardId}`,
      });
      added++;
    }
    console.log(` + ${path.basename(dir)}: ${added.toLocaleString()}패산 (${(added * 4).toLocaleString()}국) 병합`);
  }

  if (!modelIds || mergedBoards.length === 0) {
    console.error('[오류] 병합할 유효한 패산 데이터가 없습니다.');
    process.exit(1);
  }

  const outDir = path.join(resultsRoot, outName);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'meta.json'),
    JSON.stringify(
      {
        runId: outName,
        mergedFrom: inputTokens,
        createdAt: new Date().toISOString(),
        preset,
        h2h: h2hMode,
        modelIds,
      },
      null,
      2,
    ),
    'utf8',
  );
  fs.writeFileSync(
    path.join(outDir, 'boards.jsonl'),
    `${mergedBoards.map((b) => JSON.stringify(b)).join('\n')}\n`,
    'utf8',
  );

  const report = buildArenaSummary({
    runId: outName,
    preset,
    h2hMode,
    modelIds,
    boards: mergedBoards,
    bootstrapIters: 4000,
  });
  const written = writeArenaArtifacts(outDir, report, mergedBoards);

  console.log('\n========================================================================');
  console.log(` ✓ 무손실 병합 완료: ${outName}`);
  console.log(`   총 ${mergedBoards.length.toLocaleString()}패산 (${report.totalRounds.toLocaleString()}국) · 중복 제외 ${skippedDupes}패산`);
  console.log(`   FFA ${report.ffaRounds.toLocaleString()}국 (${report.ffaFullMatches} 일장전) · 1:3 ${report.h2hRounds.toLocaleString()}국`);
  console.log(`   - JSON      : ${written.jsonPath}`);
  console.log(`   - Markdown  : ${written.mdPath}`);
  console.log(`   - Dashboard : ${written.htmlPath}`);
  console.log('========================================================================');
}

main();
