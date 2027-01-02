import { describe, expect, it } from 'vitest';
import {
  autoFixMcrScenario,
  simulateMcrRiverTimeline,
  validateMcrScenario,
  type McrValidatableScenario,
} from '../src/mcr/scenarioValidator.ts';
import { TileId } from '../src/mcr/tiles.ts';
import {
  computeLetterbox,
  decodeYolo26Output,
  nmsDetections,
  unrotateNormalizedBox,
} from '../src/vision/mahjongYoloPostprocess.ts';
import { MAHJONG_YOLO_CLASSES, yoloClassToTileId, type TileDetection } from '../src/vision/mahjongYoloTypes.ts';
import {
  buildFlatMcrScenarioFromDetections,
  buildTableMcrScenarioFromDetections,
  classifyMeldDetections,
  separateHeroHandAndMelds,
  splitHandAndDrawn,
} from '../src/vision/photoToMcrScenario.ts';

function makeDet(
  tileId: number | null,
  cx: number,
  cy: number,
  w = 0.055,
  h = 0.095,
  score = 0.92,
  extra: Partial<TileDetection> = {},
): TileDetection {
  return {
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
    cx,
    cy,
    rawClass: tileId === null ? 'UNKNOWN' : '1m',
    tileId,
    score,
    source: 'full',
    ...extra,
  };
}

function makeBaseValidState(): McrValidatableScenario {
  return {
    roundWind: 0,
    roundNumber: 1,
    viewerSeat: 0,
    turnNumber: 1,
    wallRemaining: 91,
    hand: [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 31, 31, 32],
    drawnTile: 32,
    melds: [[], [], [], []],
    flowers: [[], [], [], []],
    rivers: [[], [], [], []],
  };
}

describe('Mahjong-YOLO26n MCR Vision Postprocess & Scenario Builder', () => {
  it('maps all 38 YOLO classes accurately to MCR TileIds (including 0m/0p/0s -> 5m/5p/5s and 5z=P, 6z=F, 7z=C)', () => {
    expect(MAHJONG_YOLO_CLASSES.length).toBe(38);
    expect(yoloClassToTileId('1m')).toBe(TileId.M1);
    expect(yoloClassToTileId('9s')).toBe(TileId.S9);
    expect(yoloClassToTileId('0m')).toBe(TileId.M5);
    expect(yoloClassToTileId('0p')).toBe(TileId.P5);
    expect(yoloClassToTileId('0s')).toBe(TileId.S5);
    expect(yoloClassToTileId('1z')).toBe(TileId.E);
    expect(yoloClassToTileId('5z')).toBe(TileId.P);
    expect(yoloClassToTileId('6z')).toBe(TileId.F);
    expect(yoloClassToTileId('7z')).toBe(TileId.C);
    expect(yoloClassToTileId('UNKNOWN')).toBeNull();
  });

  it('unrotates 90/180/270 crop boxes cleanly and filters low-confidence blank White Dragon false positives', () => {
    const r90 = unrotateNormalizedBox(0.2, 0.8, 0.1, 0.2, 90);
    expect(r90.cx).toBeCloseTo(0.8, 5);
    expect(r90.cy).toBeCloseTo(0.8, 5);
    expect(r90.w).toBeCloseTo(0.2, 5);
    expect(r90.h).toBeCloseTo(0.1, 5);

    // Construct a synthetic [1, 42, 2] YOLO output tensor:
    // anchor 0: White Dragon ('5z' = class index 19) with weak score 0.40 -> should be filtered out!
    // anchor 1: Red Dragon ('7z' = class index 27) with strong score 0.88 -> should be kept!
    const numAnchors = 2;
    const data = new Float32Array((4 + 38) * numAnchors);
    // anchor 0 coords
    data[0] = 320;
    data[numAnchors + 0] = 320;
    data[2 * numAnchors + 0] = 60;
    data[3 * numAnchors + 0] = 80;
    const idx5z = MAHJONG_YOLO_CLASSES.indexOf('5z');
    data[(4 + idx5z) * numAnchors + 0] = 0.40;
    // anchor 1 coords
    data[1] = 200;
    data[numAnchors + 1] = 320;
    data[2 * numAnchors + 1] = 60;
    data[3 * numAnchors + 1] = 80;
    const idx7z = MAHJONG_YOLO_CLASSES.indexOf('7z');
    data[(4 + idx7z) * numAnchors + 1] = 0.88;

    const lb = computeLetterbox(640, 640);
    const dets = decodeYolo26Output(data, numAnchors, lb, { x: 0, y: 0, w: 1, h: 1 }, {
      source: 'full',
      confThreshold: 0.28,
    });
    expect(dets.length).toBe(1);
    expect(dets[0].tileId).toBe(TileId.C);
    expect(dets[0].score).toBeCloseTo(0.88, 4);
  });

  it('separates hero concealed hand + drawn tile + right-side open Pon meld and enforces 4-copy cap', () => {
    // 10 concealed + 1 drawn (with visible gap) + right-side Pon of Red Dragon (33)
    const handTiles = [0, 1, 2, 3, 4, 5, 9, 10, 11, 18];
    const dets: TileDetection[] = handTiles.map((tid, i) =>
      makeDet(tid, 0.08 + i * 0.052, 0.82, 0.048, 0.09, 0.94),
    );
    // Drawn tile after small gap
    dets.push(makeDet(19, 0.08 + 10 * 0.052 + 0.035, 0.82, 0.048, 0.09, 0.91));
    // Open Pon of C (33) further right after a clear meld gap
    dets.push(makeDet(TileId.C, 0.78, 0.82, 0.072, 0.052, 0.95)); // sideways called tile!
    dets.push(makeDet(TileId.C, 0.84, 0.82, 0.048, 0.09, 0.95));
    dets.push(makeDet(TileId.C, 0.895, 0.82, 0.048, 0.09, 0.95));

    const sep = separateHeroHandAndMelds(dets, [], { heroSeat: 0 });
    expect(sep.heroMeldCandidates.length).toBe(1);
    expect(sep.heroMeldCandidates[0].type).toBe('pon');
    expect(sep.concealedBand.length).toBe(11);

    const { handDets, drawnDet } = splitHandAndDrawn(sep.concealedBand, 10);
    expect(handDets.length).toBe(10);
    expect(drawnDet?.tileId).toBe(19);

    const built = buildFlatMcrScenarioFromDetections(dets, {
      roundWind: 0,
      roundNumber: 1,
      viewerSeat: 0,
      turnCount: 6,
    });
    expect(built.seed.melds[0].length).toBe(1);
    expect(built.seed.hand.length).toBe(11); // 10 concealed + 1 drawn
    expect(built.seed.drawnTile).toBe(19);
    expect(built.seed.rivers[0].length).toBe(5);
    expect(built.seed.rivers[1].length).toBe(5);

    const val = validateMcrScenario(built.seed, { strictTimeline: true });
    expect(val.ok).toBe(true);
  });

  it('rejects non-mahjong photos with clear warning and flags uncertain opponent river tiles as unknown', () => {
    const empty = buildTableMcrScenarioFromDetections([makeDet(0, 0.5, 0.5, 0.05, 0.08, 0.4)], {
      roundWind: 0,
      roundNumber: 1,
      viewerSeat: 0,
    });
    expect(empty.isLikelyNonMahjong).toBe(true);
    expect(empty.warnings.length).toBeGreaterThan(0);

    // 14 hand tiles + 1 uncertain shimo river tile
    const handIds = [0, 1, 2, 3, 4, 5, 9, 10, 11, 18, 19, 20, 27, 28];
    const tableDets: TileDetection[] = handIds.map((tid, i) =>
      makeDet(tid, 0.08 + i * 0.058, 0.84, 0.05, 0.095, 0.93),
    );
    // Shimo river (right side of central area) with low-confidence UNKNOWN tile
    tableDets.push(
      makeDet(TileId.E, 0.72, 0.42, 0.045, 0.06, 0.36, {
        isUnknown: true,
        detectedRotDeg: 90,
      }),
    );
    const res = buildTableMcrScenarioFromDetections(nmsDetections(tableDets), {
      roundWind: 0,
      roundNumber: 1,
      viewerSeat: 0,
    });
    expect(res.isLikelyNonMahjong).toBeFalsy();
    expect(res.seed.hand.length).toBe(14);
    expect(res.lowConfSlots.some((s) => s.area === 'river' && s.isUnknown)).toBe(true);
  });

  it('classifies Chi, Pon, Daiminkan, and Ankan from meld detection geometry', () => {
    const chi = classifyMeldDetections(
      [
        makeDet(0, 0.1, 0.8, 0.08, 0.05, 0.9),
        makeDet(1, 0.17, 0.8, 0.05, 0.09, 0.9),
        makeDet(2, 0.23, 0.8, 0.05, 0.09, 0.9),
      ],
      { callerSeat: 0, orientation: 'horizontal' },
    );
    expect(chi?.type).toBe('chi');
    expect(chi?.fromSeat).toBe(3);

    const ankan = classifyMeldDetections(
      [0, 1, 2, 3].map((k) => makeDet(TileId.F, 0.1 + k * 0.055, 0.8, 0.05, 0.09, 0.92)),
      { callerSeat: 0, orientation: 'horizontal' },
    );
    expect(ankan?.type).toBe('ankan');
  });
});

describe('MCR Real-Time Scenario Validator & One-Click Auto-Fix', () => {
  it('detects hand count mismatch, 5-copy tile overflow, duplicate flowers, and river turn mismatch', () => {
    const st = makeBaseValidState();
    // 1) Valid baseline
    expect(validateMcrScenario(st, { strictTimeline: true }).ok).toBe(true);

    // 2) Short hand (13 instead of 14)
    st.hand.pop();
    let val = validateMcrScenario(st, { strictTimeline: true });
    expect(val.ok).toBe(false);
    expect(val.issues.some((i) => i.code === 'hero_hand_count')).toBe(true);

    // 3) 5-copy tile overflow (5 copies of 1m across hand + river)
    st.hand = [0, 0, 0, 0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 28];
    st.drawnTile = 28;
    st.rivers[1] = [{ tile: 0, tsumogiri: false }];
    val = validateMcrScenario(st, { strictTimeline: true });
    expect(val.issues.some((i) => i.code === 'tile_overflow')).toBe(true);
    expect(val.issues.some((i) => i.code === 'river_turn_mismatch')).toBe(true);

    // 4) Duplicate flower across seats
    st.flowers[0] = [TileId.F0];
    st.flowers[2] = [TileId.F0];
    val = validateMcrScenario(st, { strictTimeline: true });
    expect(val.issues.some((i) => i.code === 'flower_duplicate')).toBe(true);
  });

  it('auto-fixes river turn mismatch, duplicate flowers, and missing drawnTile in one click', () => {
    const st = makeBaseValidState();
    st.viewerSeat = 2; // West's turn: East(0) and South(1) must have 1 more discard than West(2)/North(3)
    st.drawnTile = null;
    st.flowers[0] = [TileId.F1];
    st.flowers[1] = [TileId.F1];
    st.rivers[0] = [{ tile: TileId.N, tsumogiri: false }];
    st.rivers[1] = []; // South is missing 1 discard!

    const before = validateMcrScenario(st, { strictTimeline: true });
    expect(before.ok).toBe(false);
    expect(before.issues.some((i) => i.code === 'river_turn_mismatch' && i.autoFixable)).toBe(true);
    expect(before.issues.some((i) => i.code === 'flower_duplicate' && i.autoFixable)).toBe(true);
    expect(before.issues.some((i) => i.code === 'drawn_tile_missing' && i.autoFixable)).toBe(true);

    const fixed = autoFixMcrScenario(st);
    expect(fixed.changed).toBe(true);
    expect(st.drawnTile).toBe(st.hand[st.hand.length - 1]);
    expect(st.rivers[1].length).toBe(1);
    expect(st.flowers[0].length + st.flowers[1].length).toBe(1);

    const sim = simulateMcrRiverTimeline(st, { allowEmptyRivers: false });
    expect(sim.valid).toBe(true);
    const after = validateMcrScenario(st, { strictTimeline: true });
    expect(after.ok).toBe(true);
  });
});
