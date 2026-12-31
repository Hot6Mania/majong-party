/**
 * On-Device MCR AI Paipu Review Engine (`mcrAiReview.ts`).
 * Evaluates every decision of a target player using any local MCR AI model,
 * enriched with:
 *  - Mars TokenTransformer multi-head metrics (EV, win%, 8-fan%, deal-in%, fan buckets)
 *  - Dannibal DealIn-PC-V2 calibrated 8-fan Ron deal-in probability per discard
 *  - Automatic plain-Korean blunder explanation (`explanationKo`)
 */

import { formatActionLabelKo } from '../ai/features/action235.ts';
import type { McrLegalAction } from '../mcr/mcrGame.ts';
import type { AiCandidateHint, AiStateEvaluation, McrAiDecisionProvider } from '../session/types.ts';
import type { SavedMatchRecord } from '../storage/matchHistory.ts';
import { isCoachAndReviewAllowedModelId } from '../storage/mcrModelCatalog.ts';
import { buildRoundReplayFrames } from './mcrReplay.ts';

export type ReviewSeverity = 'match' | 'good' | 'minor' | 'bad' | 'critical';

export interface ReviewedDecision {
  roundIndex: number;
  stepIdx: number;
  turnNumber: number;
  seat: number;
  playerIdx: number;
  actualAction: McrLegalAction;
  actualLabel: string;
  actualProb: number;
  actualRank: number; // 1-based
  aiTopAction: McrLegalAction;
  aiTopLabel: string;
  aiTopProb: number;
  probGap: number; // aiTopProb - actualProb
  /** EV loss in MCR points (bestEv - actualEv) when multi-head model is used */
  evLoss?: number;
  actualEv?: number;
  bestEv?: number;
  actualDealIn?: number;
  bestDealIn?: number;
  actualEightFan?: number;
  bestEightFan?: number;
  stateEval?: AiStateEvaluation;
  explanationKo?: string;
  severity: ReviewSeverity;
  candidates: AiCandidateHint[];
}

export interface MatchAiReviewResult {
  modelId: string;
  modelName: string;
  focusPlayerIdx: number;
  reviewedAt: number;
  decisions: ReviewedDecision[];
  totalDecisions: number;
  top1Rate: number; // 0..100
  top3Rate: number; // 0..100
  blunderCount: number; // bad + critical
  criticalCount: number;
  avgEvLoss?: number;
  avgProbGap?: number; // 0..100
  grade: 'S+' | 'S' | 'A' | 'B' | 'C' | 'D';
}

function sameAction(a: McrLegalAction, b: McrLegalAction): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'skip' || a.type === 'hu') return true;
  if (a.type === 'chi') {
    if (a.chiMidTile !== undefined && b.chiMidTile !== undefined) return a.chiMidTile === b.chiMidTile;
    return a.consume?.[0] === b.consume?.[0] && a.consume?.[1] === b.consume?.[1];
  }
  return a.tile === b.tile;
}

function classifySeverity(
  rank: number,
  probGap: number,
  actualProb: number,
  evLoss?: number,
): ReviewSeverity {
  if (rank === 1) return 'match';
  if (evLoss !== undefined && evLoss >= 4.5 && probGap >= 0.25) return 'critical';
  if (probGap < 0.12 || actualProb >= 0.25) return 'good';
  if (probGap < 0.30) return 'minor';
  if (probGap < 0.55) return 'bad';
  return 'critical';
}

function computeGrade(top1Rate: number, blunderRate: number): MatchAiReviewResult['grade'] {
  if (top1Rate >= 78 && blunderRate <= 4) return 'S+';
  if (top1Rate >= 68 && blunderRate <= 8) return 'S';
  if (top1Rate >= 56 && blunderRate <= 14) return 'A';
  if (top1Rate >= 44) return 'B';
  if (top1Rate >= 32) return 'C';
  return 'D';
}

function buildAutoExplanation(
  severity: ReviewSeverity,
  top: AiCandidateHint,
  actual: AiCandidateHint | undefined,
  evLoss: number | undefined,
): string | undefined {
  if (severity === 'match' || severity === 'good') return undefined;
  const notes: string[] = [];

  if (
    actual?.dealInProb !== undefined &&
    top.dealInProb !== undefined &&
    actual.dealInProb - top.dealInProb >= 0.03
  ) {
    notes.push(
      `방총 위험이 ${(actual.dealInProb * 100).toFixed(1)}%로 높았어요 · 추천 ${top.label} 방총률 ${(top.dealInProb * 100).toFixed(1)}%`,
    );
  }
  if (
    actual?.eightFanProb !== undefined &&
    top.eightFanProb !== undefined &&
    top.eightFanProb - actual.eightFanProb >= 0.08
  ) {
    notes.push(
      `최소 8점 달성률이 ${Math.round(top.eightFanProb * 100)}% → ${Math.round(actual.eightFanProb * 100)}%로 낮아졌어요`,
    );
  }
  if (evLoss !== undefined && evLoss >= 1.2) {
    notes.push(`기대 점수가 -${evLoss.toFixed(1)}점 줄어든 선택이에요`);
  }
  if (notes.length === 0) {
    if (top.action.type === 'chi' || top.action.type === 'pon' || top.action.type === 'daiminkan') {
      notes.push(`AI는 ${top.label} 후로로 속도와 타점을 함께 챙기는 방향을 추천했어요`);
    } else if (actual?.action.type === 'chi' || actual?.action.type === 'pon') {
      notes.push(`무리한 후로보다 ${top.label}로 멘젠·유연성을 유지하는 편이 유리했어요`);
    } else {
      notes.push(`AI는 ${top.label} (${Math.round(top.prob * 100)}%) 선택을 더 높게 평가했어요`);
    }
  }
  return notes.join(' · ');
}

export async function runMatchAiReview(
  match: SavedMatchRecord,
  aiProvider: McrAiDecisionProvider,
  modelId: string,
  modelName: string,
  focusPlayerIdx: number,
  onProgress?: (done: number, total: number) => void,
): Promise<MatchAiReviewResult> {
  if (!isCoachAndReviewAllowedModelId(modelId)) {
    throw new Error(
      '초급·중급 휴리스틱 봇으로는 AI 복기를 실행할 수 없습니다. 딥러닝 AI 모델을 다운로드한 뒤 선택해 주세요.',
    );
  }
  const tasks: Array<{
    roundIndex: number;
    stepIdx: number;
    turnNumber: number;
    seat: number;
    playerIdx: number;
    ctx: NonNullable<ReturnType<typeof buildRoundReplayFrames>[number]['decisionCtx']>;
    actualAction: McrLegalAction;
  }> = [];

  for (const round of match.rounds) {
    const frames = buildRoundReplayFrames(round);
    for (const f of frames) {
      if (!f.decisionCtx || !f.actualAction) continue;
      const pIdx = round.seatToPlayer[f.actorSeat];
      if (focusPlayerIdx >= 0 && pIdx !== focusPlayerIdx) continue;
      tasks.push({
        roundIndex: round.roundIndex,
        stepIdx: f.stepIdx,
        turnNumber: f.turnNumber,
        seat: f.actorSeat,
        playerIdx: pIdx,
        ctx: f.decisionCtx,
        actualAction: f.actualAction,
      });
    }
  }

  const decisions: ReviewedDecision[] = [];
  const total = tasks.length;
  onProgress?.(0, total);

  for (let i = 0; i < total; i++) {
    const t = tasks[i];
    const out = aiProvider.evaluateForAssist
      ? (await aiProvider.evaluateForAssist(modelId, t.ctx, true)) ?? (await aiProvider.chooseAction(modelId, t.ctx))
      : await aiProvider.chooseAction(modelId, t.ctx);

    const cands = out.candidates;
    const top = cands[0] ?? {
      action: t.actualAction,
      label: formatActionLabelKo(t.actualAction),
      prob: 1,
    };
    const foundIdx = cands.findIndex((c) => sameAction(c.action, t.actualAction));
    const actualCand = foundIdx >= 0 ? cands[foundIdx] : undefined;
    const actualRank = foundIdx >= 0 ? foundIdx + 1 : cands.length + 1;
    const actualProb = actualCand?.prob ?? 0;
    const probGap = Math.max(0, top.prob - actualProb);

    const evVals = cands.map((c) => c.ev).filter((v): v is number => v !== undefined && Number.isFinite(v));
    const maxEv = evVals.length > 0 ? Math.max(...evVals) : undefined;
    const minEv = evVals.length > 0 ? Math.min(...evVals) : undefined;
    const hasMeaningfulEvSpread =
      maxEv !== undefined && minEv !== undefined && maxEv - minEv >= 0.05;
    const bestEv = hasMeaningfulEvSpread ? maxEv : undefined;
    const evLoss =
      bestEv !== undefined && actualCand?.ev !== undefined
        ? Math.max(0, bestEv - actualCand.ev)
        : undefined;
    const severity = classifySeverity(actualRank, probGap, actualProb, evLoss);
    const explanationKo = buildAutoExplanation(severity, top, actualCand, evLoss);

    decisions.push({
      roundIndex: t.roundIndex,
      stepIdx: t.stepIdx,
      turnNumber: t.turnNumber,
      seat: t.seat,
      playerIdx: t.playerIdx,
      actualAction: t.actualAction,
      actualLabel: formatActionLabelKo(t.actualAction),
      actualProb,
      actualRank,
      aiTopAction: top.action,
      aiTopLabel: top.label,
      aiTopProb: top.prob,
      probGap,
      evLoss,
      actualEv: hasMeaningfulEvSpread ? actualCand?.ev : undefined,
      bestEv,
      actualDealIn: actualCand?.dealInProb,
      bestDealIn: top.dealInProb,
      actualEightFan: actualCand?.eightFanProb,
      bestEightFan: top.eightFanProb,
      stateEval: out.stateEval,
      explanationKo,
      severity,
      candidates: cands.slice(0, 5),
    });

    onProgress?.(i + 1, total);
    if (i % 4 === 3) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const n = decisions.length;
  const top1Cnt = decisions.filter((d) => d.actualRank === 1).length;
  const top3Cnt = decisions.filter((d) => d.actualRank <= 3).length;
  const blunderCnt = decisions.filter((d) => d.severity === 'bad' || d.severity === 'critical').length;
  const criticalCnt = decisions.filter((d) => d.severity === 'critical').length;
  const top1Rate = n > 0 ? (top1Cnt * 100) / n : 0;
  const top3Rate = n > 0 ? (top3Cnt * 100) / n : 0;
  const blunderRate = n > 0 ? (blunderCnt * 100) / n : 0;

  const evLosses = decisions.map((d) => d.evLoss).filter((v): v is number => v !== undefined);
  const rawAvgEvLoss =
    evLosses.length > 0 ? evLosses.reduce((s, v) => s + v, 0) / evLosses.length : undefined;
  const avgEvLoss =
    rawAvgEvLoss !== undefined && evLosses.some((v) => v >= 0.01) ? rawAvgEvLoss : undefined;
  const avgProbGap =
    n > 0 ? (decisions.reduce((s, d) => s + d.probGap, 0) * 100) / n : 0;

  return {
    modelId,
    modelName,
    focusPlayerIdx,
    reviewedAt: Date.now(),
    decisions,
    totalDecisions: n,
    top1Rate,
    top3Rate,
    blunderCount: blunderCnt,
    criticalCount: criticalCnt,
    avgEvLoss,
    avgProbGap,
    grade: computeGrade(top1Rate, blunderRate),
  };
}
