import { describe, expect, it } from 'vitest';
import { BlockType, type ScoreBlock, type ScoreHand } from '../src/mcr/handDivider.ts';
import { type WinningConditions, calculateMcrScore, getTenpaiTiles } from '../src/mcr/scoreCalculator.ts';
import { mcrShanten } from '../src/mcr/shanten.ts';
import { TileId, botzoneIdxToTileId, botzoneToTileId, tileIdToBotzone, tileIdToBotzoneIdx } from '../src/mcr/tiles.ts';
import { Yaku } from '../src/mcr/yakuCatalog.ts';

/** Parse shorthand like "[234s]147m258s36999p" (same format as MCR-Masters-Game tests) */
function parseHand(raw: string): ScoreHand {
  const tiles = new Array<number>(35).fill(0);
  const callBlocks: ScoreBlock[] = [];

  const suitOffset = (ch: string): number => {
    if (ch === 'm') return 0;
    if (ch === 'p') return 9;
    if (ch === 's') return 18;
    if (ch === 'z') return 27;
    throw new Error(`Unknown suit ${ch}`);
  };

  let i = 0;
  let buf: number[] = [];
  let inBracket = false;
  let bracketBuf: number[] = [];

  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '[') {
      inBracket = true;
      bracketBuf = [];
    } else if (ch === ']') {
      inBracket = false;
      if (bracketBuf.length === 3) {
        const sorted = [...bracketBuf].sort((a, b) => a - b);
        const type = sorted[0] === sorted[1] ? BlockType.TRIPLET : BlockType.SEQUENCE;
        callBlocks.push({ type, tile: sorted[0], isOpened: true });
      } else if (bracketBuf.length === 4) {
        callBlocks.push({ type: BlockType.QUAD, tile: bracketBuf[0], isOpened: true });
      }
      for (const t of bracketBuf) tiles[t] += 1;
      bracketBuf = [];
    } else if (ch >= '1' && ch <= '9') {
      buf.push(Number(ch));
    } else if ('mpsz'.includes(ch)) {
      const off = suitOffset(ch);
      for (const n of buf) {
        const tid = off + (n - 1);
        if (inBracket) bracketBuf.push(tid);
        else tiles[tid] += 1;
      }
      buf = [];
    }
    i++;
  }

  return { tiles, callBlocks };
}

function makeWc(
  winningTile: number,
  isDiscarded = true,
  extra: Partial<WinningConditions> = {},
): WinningConditions {
  return {
    winningTile,
    isDiscarded,
    isLastTileInGame: false,
    isLastTileOfItsKind: false,
    isReplacementTile: false,
    isRobbingTheKong: false,
    seatWind: TileId.E,
    roundWind: TileId.E,
    ...extra,
  };
}

describe('MCR Tile Mapping & Botzone Compatibility', () => {
  it('round-trips all 34 normal tiles between internal TileId and Botzone indices/strings', () => {
    for (let id = 0; id < 34; id++) {
      const bzStr = tileIdToBotzone(id);
      expect(botzoneToTileId(bzStr)).toBe(id);
      const bzIdx = tileIdToBotzoneIdx(id);
      expect(botzoneIdxToTileId(bzIdx)).toBe(id);
    }
    // Explicitly verify Botzone T = Sou (18..26), B = Pin (9..17)
    expect(tileIdToBotzone(TileId.P1)).toBe('B1');
    expect(tileIdToBotzone(TileId.S1)).toBe('T1');
    expect(tileIdToBotzoneIdx(TileId.S1)).toBe(9);
    expect(tileIdToBotzoneIdx(TileId.P1)).toBe(18);
  });
});

describe('MCR 81-Fan Score Calculator (Golden Tests from MCR-Masters-Game)', () => {
  const cases: Array<{
    name: string;
    hand: string;
    wc: WinningConditions;
    expected: Array<[Yaku, number]>;
  }> = [
    {
      name: 'BigFourWinds + FourConcealedPungs + HalfFlush + SingleWait',
      hand: '66m111222333444z',
      wc: makeWc(TileId.M6, true),
      expected: [
        [Yaku.BigFourWinds, 88],
        [Yaku.FourConcealedPungs, 64],
        [Yaku.HalfFlush, 6],
        [Yaku.SingleWait, 1],
      ],
    },
    {
      name: 'FourConcealedPungs + AllTerminals + DoublePung(x2) + SingleWait',
      hand: '11999m111p111999s',
      wc: makeWc(TileId.M1, true),
      expected: [
        [Yaku.FourConcealedPungs, 64],
        [Yaku.AllTerminals, 64],
        [Yaku.DoublePung, 4],
        [Yaku.SingleWait, 1],
      ],
    },
    {
      name: 'FullFlush + PureStraight + ConcealedHand + AllChows + ClosedWait',
      hand: '12223456567789p',
      wc: makeWc(TileId.P2, true),
      expected: [
        [Yaku.FullFlush, 24],
        [Yaku.PureStraight, 16],
        [Yaku.ConcealedHand, 2],
        [Yaku.AllChows, 2],
        [Yaku.ClosedWait, 1],
      ],
    },
    {
      name: 'MixedShiftedChows + ConcealedHand + ShortStraight + SingleWait',
      hand: '123m234s345p456m77z',
      wc: makeWc(TileId.C, true),
      expected: [
        [Yaku.MixedShiftedChows, 6],
        [Yaku.ConcealedHand, 2],
        [Yaku.ShortStraight, 1],
        [Yaku.SingleWait, 1],
      ],
    },
    {
      name: 'ThirteenOrphans + FullyConcealedHand',
      hand: '19m19s19p12345677z',
      wc: makeWc(TileId.P1, false),
      expected: [
        [Yaku.ThirteenOrphans, 88],
        [Yaku.FullyConcealedHand, 4],
      ],
    },
    {
      name: 'KnittedStraight + AllChows + SelfDrawn',
      hand: '[234s]147m258s36999p',
      wc: makeWc(TileId.P9, false),
      expected: [
        [Yaku.KnittedStraight, 12],
        [Yaku.AllChows, 2],
        [Yaku.SelfDrawn, 1],
      ],
    },
    {
      name: 'KnittedStraight + SingleWait + SelfDrawn',
      hand: '[234s]147m258s369p11z',
      wc: makeWc(TileId.E, false),
      expected: [
        [Yaku.KnittedStraight, 12],
        [Yaku.SingleWait, 1],
        [Yaku.SelfDrawn, 1],
      ],
    },
    {
      name: 'KnittedStraight + LesserHonorsAndKnittedTiles + FullyConcealedHand',
      hand: '147m258p369s12345z',
      wc: makeWc(TileId.E, false),
      expected: [
        [Yaku.KnittedStraight, 12],
        [Yaku.LesserHonorsAndKnittedTiles, 12],
        [Yaku.FullyConcealedHand, 4],
      ],
    },
    {
      name: 'ThreeKongs + AllPungs + AllSimples + DoublePung + SingleWait',
      hand: '[4444m][5555m][2222s]222p66p',
      wc: makeWc(TileId.P6, true),
      expected: [
        [Yaku.ThreeKongs, 32],
        [Yaku.AllPungs, 6],
        [Yaku.AllSimples, 2],
        [Yaku.DoublePung, 2],
        [Yaku.SingleWait, 1],
      ],
    },
    {
      name: 'FullyConcealedHand + AllChows + AllSimples + MixedDoubleChow(x2) + ShortStraight',
      hand: '345678m67888p45s3s',
      wc: makeWc(TileId.S3, false),
      expected: [
        [Yaku.FullyConcealedHand, 4],
        [Yaku.AllChows, 2],
        [Yaku.AllSimples, 2],
        [Yaku.MixedDoubleChow, 2],
        [Yaku.ShortStraight, 1],
      ],
    },
  ];

  for (const tc of cases) {
    it(tc.name, () => {
      const hand = parseHand(tc.hand);
      const res = calculateMcrScore(hand, tc.wc);
      expect(res.isComplete).toBe(true);
      const actual = res.yakus.map((y) => [y.yaku, y.score] as [Yaku, number]).sort((a, b) => a[0] - b[0]);
      const expected = [...tc.expected].sort((a, b) => a[0] - b[0]);
      expect(actual).toEqual(expected);
      const expectedSum = expected.reduce((s, [, pts]) => s + pts, 0);
      expect(res.totalScore).toBe(expectedSum);
    });
  }

  it('recognizes ChickenHand (무번화, 8pt) when no other yaku applies', () => {
    // Open hand, all 3 suits + honors (22z pair), mixed chows/pung with no matching yaku, ryanmen ron wait
    // [234m] 567p 345s 666s 22z winning on 3s (ryanmen 45s -> 3s/6s), discarded, seat=E, round=E
    const hand = parseHand('[234m]567p345s666s22z');
    const res = calculateMcrScore(hand, makeWc(TileId.S3, true, { seatWind: TileId.E, roundWind: TileId.E }));
    expect(res.isComplete).toBe(true);
    expect(res.totalScore).toBe(8);
    expect(res.yakus.map((y) => y.yaku)).toEqual([Yaku.ChickenHand]);
  });

  it('recognizes NineGates (88pt) on 9-sided wait', () => {
    const hand = parseHand('1112345678999m5m');
    const res = calculateMcrScore(hand, makeWc(TileId.M5, true));
    expect(res.isComplete).toBe(true);
    expect(res.yakus.some((y) => y.yaku === Yaku.NineGates)).toBe(true);
    expect(res.totalScore).toBeGreaterThanOrEqual(88);
  });

  it('recognizes SevenShiftedPairs (88pt)', () => {
    const hand = parseHand('11223344556677p');
    const res = calculateMcrScore(hand, makeWc(TileId.P4, true));
    expect(res.isComplete).toBe(true);
    expect(res.yakus.some((y) => y.yaku === Yaku.SevenShiftedPairs)).toBe(true);
    expect(res.totalScore).toBe(88);
  });

  it('computes tenpai tiles accurately including 9-sided wait', () => {
    const hand = parseHand('1112345678999m');
    const waits = getTenpaiTiles(hand);
    expect(waits).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('computes MCR shanten accurately for regular, 7-pairs, and 13-orphans', () => {
    const tenpaiRegular = parseHand('123m456p789s234m5m');
    expect(mcrShanten(tenpaiRegular.tiles, 0).shanten).toBe(0);

    const tenpaiSeven = parseHand('112233445566m7p');
    expect(mcrShanten(tenpaiSeven.tiles, 0).sevenPairs).toBe(0);

    const tenpaiOrphans = parseHand('19m19p19s1234567z');
    expect(mcrShanten(tenpaiOrphans.tiles, 0).thirteenOrphans).toBe(0);
  });
});
