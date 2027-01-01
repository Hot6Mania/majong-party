import { describe, expect, it } from 'vitest';
import { DEAL_TABLE, MATCH_LENGTH_ROUNDS, McrGameEngine } from '../src/mcr/mcrGame.ts';
import { TileId, isFlowerTile } from '../src/mcr/tiles.ts';
import { Yaku } from '../src/mcr/yakuCatalog.ts';

describe('MCR 144-Tile Game Engine & Match Lengths', () => {
  it('defaults to full 16-round match (일장전 · 북4국) and supports all 4 match lengths', () => {
    const defGame = new McrGameEngine({ seed: 42 });
    expect(defGame.matchLength).toBe('full');
    expect(defGame.totalRounds).toBe(16);
    expect(MATCH_LENGTH_ROUNDS).toEqual({
      one_round: 1,
      east: 4,
      half: 8,
      full: 16,
    });
  });

  it('replaces all initial flowers from the back of the wall and preserves 144-tile invariant', () => {
    const game = new McrGameEngine({ seed: 12345 });
    let totalTiles = game.wallRemaining;
    for (const st of game.seats) {
      // No flowers remain in concealed hand after init flower replacement
      expect(st.hand.some((t) => isFlowerTile(t))).toBe(false);
      totalTiles += st.hand.length + st.flowers.length;
    }
    expect(totalTiles).toBe(144);
    expect(game.seats[0].hand.length).toBe(14);
    expect(game.seats[1].hand.length).toBe(13);
    expect(game.seats[2].hand.length).toBe(13);
    expect(game.seats[3].hand.length).toBe(13);
  });

  it('rotates seats accurately across all 16 rounds of 일장전 using official _DEAL_TABLE', () => {
    const game = new McrGameEngine({ matchLength: 'full', seed: 99 });
    for (let r = 0; r < 16; r++) {
      expect(game.roundIndex).toBe(r);
      expect(game.roundWind).toBe(Math.floor(r / 4));
      expect(game.roundNumber).toBe((r % 4) + 1);
      expect(game.playerToSeat).toEqual([...DEAL_TABLE[r]]);
      // Every seat maps to a distinct player 0..3
      expect(new Set(game.seatToPlayer).size).toBe(4);
      if (r < 15) game.startRound(r + 1);
    }
  });

  it('completes a full 16-round stress test with zero illegal actions and conserved scores (zero-sum)', () => {
    const game = new McrGameEngine({ matchLength: 'full', seed: 2026 });
    let totalSteps = 0;

    while (game.phase !== 'match_end') {
      if (game.phase === 'round_end') {
        expect(game.nextRound()).toBe(true);
        continue;
      }
      // Every pending seat submits a valid action (prefer hu > flower > skip > discard)
      const entries = Array.from(game.pendingActions.entries());
      expect(entries.length).toBeGreaterThan(0);
      for (const [seat, acts] of entries) {
        if (!game.pendingActions.has(seat)) continue;
        const pick =
          acts.find((a) => a.type === 'hu') ??
          acts.find((a) => a.type === 'flower') ??
          acts.find((a) => a.type === 'skip') ??
          acts.find((a) => a.type === 'discard') ??
          acts[0];
        expect(game.submitAction(seat, pick)).toBe(true);
        totalSteps++;
        const curPhase: string = game.phase;
        if (curPhase === 'round_end' || curPhase === 'match_end') break;
      }
      expect(totalSteps).toBeLessThan(10000);
    }

    expect(game.completedRounds.length).toBe(16);
    // MCR scoring is strictly zero-sum across the 4 players
    const scoreSum = game.scores[0] + game.scores[1] + game.scores[2] + game.scores[3];
    expect(scoreSum).toBe(0);
    // Botzone JSONL export produces 16 valid JSON lines
    const jsonl = game.exportBotzoneJsonl().split('\n');
    expect(jsonl.length).toBe(16);
    expect(() => JSON.parse(jsonl[0])).not.toThrow();
  });

  it('settles Tsumo and Ron with official MCR 8+N payment rules and excludes flowers from 8-fan minimum', () => {
    // Construct deterministic deck where East starts with 7 pairs (24 fan) + 1 flower
    const customDeck: number[] = [];
    // East 13: 112233445566m + F0 (replaced by 7m from back) + 14th draw = 7m
    const east13 = [
      TileId.M1, TileId.M1, TileId.M2, TileId.M2, TileId.M3, TileId.M3,
      TileId.M4, TileId.M4, TileId.M5, TileId.M5, TileId.M6, TileId.M6,
      TileId.F0,
    ];
    const padOther = [
      TileId.P1, TileId.P2, TileId.P3, TileId.P4, TileId.P5, TileId.P6, TileId.P7,
      TileId.P8, TileId.P9, TileId.S1, TileId.S2, TileId.S3, TileId.S4,
    ];
    customDeck.push(...east13);
    for (let s = 1; s < 4; s++) customDeck.push(...padOther);
    customDeck.push(TileId.M7); // East 14th draw
    while (customDeck.length < 143) customDeck.push(TileId.S5);
    customDeck.push(TileId.M7); // Back of wall: flower replacement for East's F0!

    const game = new McrGameEngine({ matchLength: 'one_round', seed: 1 });
    game.startRound(0, customDeck);

    // East now has 11223344556677m (SevenShiftedPairs = 88 fan) + 1 flower = 89 fan
    const eastActs = game.pendingActions.get(0) ?? [];
    const huAct = eastActs.find((a) => a.type === 'hu');
    expect(huAct).toBeDefined();
    expect(huAct!.huScore!.totalScore).toBeGreaterThanOrEqual(88);

    expect(game.submitAction(0, huAct!)).toBe(true);
    expect(game.phase).toBe('match_end');
    expect(game.settlement?.kind).toBe('hu');
    expect(game.settlement?.isTsumo).toBe(true);
    expect(game.settlement?.flowerCount).toBe(1);
    const totalFan = game.settlement!.totalPointsWithFlowers!;
    expect(totalFan).toBe(huAct!.huScore!.totalScore + 1);
    expect(game.settlement?.scoreDeltas[0]).toBe((totalFan + 8) * 3);
    expect(game.settlement?.scoreDeltas[1]).toBe(-(totalFan + 8));
  });

  it('does NOT award OutWithReplacementTile (공상개화) on mid-round flower replacement Hu (official rulebook p.14, p.43)', () => {
    // South starts tenpai for PureStraight(청룡, 16) + AllChows(2) + NoHonor(1) + FullyConcealed(4) = 23 fan:
    // South 13 tiles: 12345678m + 234p + 55s (waiting on 9m)
    // East discards S9 -> South draws F1 -> South replaces F1 from back of wall (gets 9m) -> South Hu!
    const customDeck: number[] = [];
    const padHand = [
      TileId.P1, TileId.P2, TileId.P3, TileId.P5, TileId.P6, TileId.P7, TileId.P8,
      TileId.P9, TileId.S1, TileId.S2, TileId.S3, TileId.S7, TileId.S8,
    ];
    const south13 = [
      TileId.M1, TileId.M2, TileId.M3, TileId.M4, TileId.M5, TileId.M6,
      TileId.M7, TileId.M8, TileId.P2, TileId.P3, TileId.P4, TileId.S5, TileId.S5,
    ];
    customDeck.push(...padHand); // East 13
    customDeck.push(...south13); // South 13
    customDeck.push(...padHand); // West 13
    customDeck.push(...padHand); // North 13
    customDeck.push(TileId.S9);  // East 14th draw (will discard S9)
    customDeck.push(TileId.F1);  // South's first draw (Flower!)
    while (customDeck.length < 143) customDeck.push(TileId.S6);
    customDeck.push(TileId.M9);  // Back of wall: replacement tile for South's F1 -> completes PureStraight!

    const game = new McrGameEngine({ matchLength: 'one_round', seed: 7 });
    game.startRound(0, customDeck);

    // East discards S9
    expect(game.submitAction(0, { type: 'discard', tile: TileId.S9 })).toBe(true);
    // Skip any claims if any
    if (game.phase === 'claim') {
      for (const s of Array.from(game.pendingActions.keys())) {
        game.submitAction(s, { type: 'skip' });
      }
    }

    // Now South drew F1 -> must declare flower
    expect(game.currentSeat).toBe(1);
    const flowerAct = (game.pendingActions.get(1) ?? []).find((a) => a.type === 'flower');
    expect(flowerAct).toBeDefined();
    expect(game.submitAction(1, flowerAct!)).toBe(true);

    // South received 9m from flower replacement -> Hu is legal, and must NOT include OutWithReplacementTile!
    const huAct = (game.pendingActions.get(1) ?? []).find((a) => a.type === 'hu');
    expect(huAct).toBeDefined();
    const yakuIds = huAct!.huScore!.yakus.map((y) => y.yaku);
    expect(yakuIds).not.toContain(Yaku.OutWithReplacementTile);
    expect(yakuIds).toContain(Yaku.PureStraight);
    expect(yakuIds).toContain(Yaku.FullyConcealedHand);
  });

  it('deals via official MCR 3.5.7 3x4+1 stack order with NO dead wall (plays down to 0 remaining tiles)', () => {
    // 144 non-flower tiles (except last 2 tail tiles) with known IDs so we verify exact stack slots:
    // East gets wall[0..3, 16..19, 32..35, 48, 52]; South gets [4..7, 20..23, 36..39, 49];
    // wall[53] is South's first live draw; all 91 remaining tiles are playable with zero dead wall!
    const deck: number[] = [];
    for (let i = 0; i < 144; i++) {
      deck.push(i % 34);
    }
    const game = new McrGameEngine({ matchLength: 'one_round', seed: 11 });
    game.startRound(0, deck, true);

    expect(game.wallDealStyle).toBe('mcr_stack');
    expect(game.wallRemaining).toBe(144 - 53); // 91 live tiles, NO dead wall

    const expectedEast = [
      deck[0], deck[1], deck[2], deck[3],
      deck[16], deck[17], deck[18], deck[19],
      deck[32], deck[33], deck[34], deck[35],
      deck[48], deck[52],
    ].sort((a, b) => a - b);
    expect([...game.seats[0].hand].sort((a, b) => a - b)).toEqual(expectedEast);

    const expectedSouth = [
      deck[4], deck[5], deck[6], deck[7],
      deck[20], deck[21], deck[22], deck[23],
      deck[36], deck[37], deck[38], deck[39],
      deck[49],
    ].sort((a, b) => a - b);
    expect([...game.seats[1].hand].sort((a, b) => a - b)).toEqual(expectedSouth);

    // Exhaustive draw plays all the way down to wallRemaining === 0 (no 14-tile dead wall!)
    while (game.phase !== 'match_end') {
      const entries = Array.from(game.pendingActions.entries());
      for (const [seat, acts] of entries) {
        if (!game.pendingActions.has(seat)) continue;
        const pick = acts.find((a) => a.type === 'skip') ?? acts.find((a) => a.type === 'discard') ?? acts[0];
        game.submitAction(seat, pick);
        const curPhase: string = game.phase;
        if (curPhase === 'round_end' || curPhase === 'match_end') break;
      }
    }
    expect(game.wallRemaining).toBe(0);
    expect(game.settlement?.kind).toBe('draw');
    expect(game.lastActionLabel?.seq).toBeGreaterThan(0);
  });

  it('resolves higher-priority claims (Hu > Daiminkan/Pon > Chi) immediately without waiting for lower-priority seats', () => {
    // 1. Pon (seat 2) beats undecided Chi (seat 1) immediately without waiting for seat 1!
    const g1 = new McrGameEngine({ matchLength: 'one_round', seed: 101 });
    g1.seats[0].hand = [TileId.M5, TileId.M1, TileId.M2, TileId.M3, TileId.P1, TileId.P2, TileId.P3, TileId.S1, TileId.S2, TileId.S3, TileId.E, TileId.E, TileId.S, TileId.S];
    g1.seats[0].drawnTile = TileId.M5;
    g1.seats[1].hand = [TileId.M4, TileId.M6, TileId.P1, TileId.P2, TileId.P3, TileId.S1, TileId.S2, TileId.S3, TileId.W, TileId.W, TileId.N, TileId.P, TileId.F]; // can Chi 5m
    g1.seats[2].hand = [TileId.M5, TileId.M5, TileId.P4, TileId.P5, TileId.P6, TileId.S4, TileId.S5, TileId.S6, TileId.E, TileId.S, TileId.W, TileId.N, TileId.C]; // can Pon 5m
    g1.seats[3].hand = [TileId.M1, TileId.M9, TileId.P1, TileId.P9, TileId.S1, TileId.S9, TileId.E, TileId.S, TileId.W, TileId.N, TileId.P, TileId.F, TileId.C];
    (g1 as any).computeTurnActions(0);

    expect(g1.submitAction(0, { type: 'discard', tile: TileId.M5 })).toBe(true);
    expect(g1.phase).toBe('claim');
    expect(g1.pendingActions.has(1)).toBe(true); // Chi candidate
    expect(g1.pendingActions.has(2)).toBe(true); // Pon candidate

    // Seat 2 submits Pon while Seat 1 has NOT responded -> resolves immediately!
    expect(g1.submitAction(2, { type: 'pon', tile: TileId.M5 })).toBe(true);
    expect(g1.phase).toBe('turn');
    expect(g1.currentSeat).toBe(2);
    expect(g1.seats[2].melds[0]?.type).toBe('pon');

    // 2. Hu (seat 3) beats undecided Chi (seat 1) and undecided Pon (seat 2) immediately!
    const g2 = new McrGameEngine({ matchLength: 'one_round', seed: 102 });
    g2.seats[0].hand = [TileId.M5, TileId.M1, TileId.M2, TileId.M3, TileId.P1, TileId.P2, TileId.P3, TileId.S1, TileId.S2, TileId.S3, TileId.E, TileId.E, TileId.S, TileId.S];
    g2.seats[0].drawnTile = TileId.M5;
    g2.seats[1].hand = [TileId.M4, TileId.M6, TileId.P1, TileId.P2, TileId.P3, TileId.S1, TileId.S2, TileId.S3, TileId.W, TileId.W, TileId.N, TileId.P, TileId.F]; // Chi
    g2.seats[2].hand = [TileId.M5, TileId.M5, TileId.P4, TileId.P5, TileId.P6, TileId.S4, TileId.S5, TileId.S6, TileId.E, TileId.S, TileId.W, TileId.N, TileId.C]; // Pon
    // Seat 3 has Pure Straight / Mixed Straight 8+ fan wait on 5m (123m 456p 789s + 46m? Use 123m 789m 46m 456p 55s -> Wait 5m = Pure Straight 16pt!)
    g2.seats[3].hand = [TileId.M1, TileId.M2, TileId.M3, TileId.M4, TileId.M6, TileId.M7, TileId.M8, TileId.M9, TileId.P4, TileId.P5, TileId.P6, TileId.S5, TileId.S5];
    (g2 as any).computeTurnActions(0);

    expect(g2.submitAction(0, { type: 'discard', tile: TileId.M5 })).toBe(true);
    expect(g2.phase).toBe('claim');
    expect(g2.pendingActions.get(1)?.some((a) => a.type === 'chi')).toBe(true);
    expect(g2.pendingActions.get(2)?.some((a) => a.type === 'pon')).toBe(true);
    expect(g2.pendingActions.get(3)?.some((a) => a.type === 'hu')).toBe(true);

    // If Seat 2 clicks Pon first, it MUST still wait for Seat 3 (who has Hu!)
    expect(g2.submitAction(2, { type: 'pon', tile: TileId.M5 })).toBe(true);
    expect(g2.phase).toBe('claim');

    // If Seat 3 clicks Skip, Seat 2's Pon now beats undecided Seat 1's Chi -> resolves immediately!
    expect(g2.submitAction(3, { type: 'skip' })).toBe(true);
    expect(g2.phase).toBe('turn');
    expect(g2.currentSeat).toBe(2);
    expect(g2.seats[2].melds[0]?.type).toBe('pon');

    // 3. Same setup, if Seat 3 clicks Hu immediately -> resolves Hu without waiting for Seat 1 or Seat 2!
    const g3 = new McrGameEngine({ matchLength: 'one_round', seed: 103 });
    g3.seats[0].hand = [TileId.M5, TileId.M1, TileId.M2, TileId.M3, TileId.P1, TileId.P2, TileId.P3, TileId.S1, TileId.S2, TileId.S3, TileId.E, TileId.E, TileId.S, TileId.S];
    g3.seats[0].drawnTile = TileId.M5;
    g3.seats[1].hand = [TileId.M4, TileId.M6, TileId.P1, TileId.P2, TileId.P3, TileId.S1, TileId.S2, TileId.S3, TileId.W, TileId.W, TileId.N, TileId.P, TileId.F];
    g3.seats[2].hand = [TileId.M5, TileId.M5, TileId.P4, TileId.P5, TileId.P6, TileId.S4, TileId.S5, TileId.S6, TileId.E, TileId.S, TileId.W, TileId.N, TileId.C];
    g3.seats[3].hand = [TileId.M1, TileId.M2, TileId.M3, TileId.M4, TileId.M6, TileId.M7, TileId.M8, TileId.M9, TileId.P4, TileId.P5, TileId.P6, TileId.S5, TileId.S5];
    (g3 as any).computeTurnActions(0);

    expect(g3.submitAction(0, { type: 'discard', tile: TileId.M5 })).toBe(true);
    expect(g3.submitAction(3, { type: 'hu', tile: TileId.M5 })).toBe(true);
    expect(g3.phase).toBe('match_end');
    expect(g3.settlement?.kind).toBe('hu');
    expect(g3.settlement?.winnerSeat).toBe(3);
  });
});
