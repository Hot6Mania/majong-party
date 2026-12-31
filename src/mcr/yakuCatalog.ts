/**
 * Official 81 MCR (Mahjong Competition Rules) Yaku / Fan catalog.
 * Verified against MCR-Masters-Game (utility.py) + Official Chinese Mahjong Competition Rules,
 * including Korean names, Hanja, English names, point values, exclusions, and voice indices.
 */

export enum Yaku {
  ChickenHand = 0,               // 무번화 (8)
  SevenShiftedPairs = 1,         // 연칠대 (88)
  ThirteenOrphans = 2,           // 십삼요 (88)
  BigFourWinds = 3,              // 대사희 (88)
  BigThreeDragons = 4,           // 대삼원 (88)
  NineGates = 5,                 // 구련보등 (88)
  AllGreen = 6,                  // 녹일색 (88)
  FourKongs = 7,                 // 사공 (88)
  FourConcealedPungs = 8,        // 사암각 (64)
  AllTerminals = 9,              // 청요구 (64)
  LittleFourWinds = 10,          // 소사희 (64)
  LittleThreeDragons = 11,       // 소삼원 (64)
  AllHonors = 12,                // 자일색 (64)
  PureTerminalChows = 13,        // 일색쌍룡회 (64)
  QuadrupleChow = 14,            // 일색사동순 (48)
  FourPureShiftedPungs = 15,     // 일색사절고 (48)
  FourPureShiftedChows = 16,     // 일색사보고 (32)
  ThreeKongs = 17,               // 삼공 (32)
  AllTerminalsAndHonors = 18,    // 혼요구 (32)
  SevenPairs = 19,               // 칠대 (24)
  GreaterHonorsAndKnittedTiles = 20, // 칠성불고 (24)
  AllEvenPungs = 21,             // 전쌍각 (24)
  FullFlush = 22,                // 청일색 (24)
  UpperTiles = 23,               // 전대 (24)
  MiddleTiles = 24,              // 전중 (24)
  LowerTiles = 25,               // 전소 (24)
  PureTripleChow = 26,           // 일색삼동순 (24)
  PureShiftedPungs = 27,         // 일색삼절고 (24)
  PureStraight = 28,             // 청룡 (16)
  ThreeSuitedTerminalChows = 29, // 삼색쌍룡회 (16)
  PureShiftedChows = 30,         // 일색삼보고 (16)
  AllFives = 31,                 // 전대오 (16)
  TriplePung = 32,               // 삼동각 (16)
  ThreeConcealedPungs = 33,      // 삼암각 (16)
  LesserHonorsAndKnittedTiles = 34, // 전불고 (12)
  KnittedStraight = 35,          // 조합룡 (12)
  UpperFour = 36,                // 대우오 (12)
  LowerFour = 37,                // 소우오 (12)
  BigThreeWinds = 38,            // 삼풍각 (12)
  LastTileDraw = 39,             // 묘수회춘 (8)
  LastTileClaim = 40,            // 해저로월 (8)
  OutWithReplacementTile = 41,   // 공상개화 (8)
  RobbingTheKong = 42,           // 창공화 (8)
  MixedStraight = 43,            // 화룡 (8)
  MixedTripleChow = 44,          // 삼색삼동순 (8)
  ReversibleTiles = 45,          // 추부도 (8)
  MixedShiftedPungs = 46,        // 삼색삼절고 (8)
  TwoConcealedKongs = 47,        // 쌍암공 (8)
  MeldedHand = 48,               // 전구인 (6)
  MixedShiftedChows = 49,        // 삼색삼보고 (6)
  AllPungs = 50,                 // 팽팽화 (6)
  HalfFlush = 51,                // 혼일색 (6)
  AllTypes = 52,                 // 오문제 (6)
  TwoDragonsPungs = 53,          // 쌍전각 (6)
  FullyConcealedHand = 54,       // 불구인 (4)
  LastTile = 55,                 // 화절장 (4)
  OutsideHand = 56,              // 전대요 (4)
  TwoMeldedKongs = 57,           // 쌍명공 (4)
  ConcealedHand = 58,            // 문전청 (2)
  DragonPung = 59,               // 전각 (2)
  PrevalentWind = 60,            // 권풍각 (2)
  SeatWind = 61,                 // 문풍각 (2)
  AllChows = 62,                 // 평화 (2)
  DoublePung = 63,               // 쌍동각 (2)
  TwoConcealedPungs = 64,        // 쌍암각 (2)
  TileHog = 65,                  // 사귀일 (2)
  ConcealedKong = 66,            // 암공 (2)
  AllSimples = 67,               // 단요 (2)
  PureDoubleChow = 68,           // 일반고 (1)
  MixedDoubleChow = 69,          // 희상봉 (1)
  ShortStraight = 70,            // 연륙 (1)
  TwoTerminalChows = 71,         // 노소부 (1)
  PungOfTerminalsOrHonors = 72,  // 요구각 (1)
  OneVoidedSuit = 73,            // 결일문 (1)
  NoHonorTiles = 74,             // 무자 (1)
  MeldedKong = 75,               // 명공 (1)
  EdgeWait = 76,                 // 변장 (1)
  SingleWait = 77,               // 단조장 (1)
  ClosedWait = 78,               // 간장 (1)
  SelfDrawn = 79,                // 자모 (1)
  FlowerTiles = 80,              // 화패 (장당 1점, 최소 8점 미포함)
}

export interface YakuInfo {
  id: Yaku;
  points: number;
  nameKo: string;
  nameZh: string;
  nameEn: string;
  descKo: string;
  /** Optional 3-digit voice wav index in /audio/voices/<char>/<idx>.wav */
  voiceIdx?: string;
}

export const YAKU_CATALOG: readonly YakuInfo[] = [
  // 88점 (7종)
  { id: Yaku.BigFourWinds, points: 88, nameKo: '대사희', nameZh: '大四喜', nameEn: 'Big Four Winds', descKo: '동·남·서·북 풍패 4종의 커쯔 또는 깡쯔로 완성', voiceIdx: '078' },
  { id: Yaku.BigThreeDragons, points: 88, nameKo: '대삼원', nameZh: '大三元', nameEn: 'Big Three Dragons', descKo: '백·발·중 삼원패 3종의 커쯔 또는 깡쯔로 완성', voiceIdx: '079' },
  { id: Yaku.AllGreen, points: 88, nameKo: '녹일색', nameZh: '绿一色', nameEn: 'All Green', descKo: '2·3·4·6·8삭과 발만으로 구성', voiceIdx: '080' },
  { id: Yaku.NineGates, points: 88, nameKo: '구련보등', nameZh: '九莲宝灯', nameEn: 'Nine Gates', descKo: '한 무늬 멘젠 1112345678999 형태에 같은 무늬 패를 더해 화료', voiceIdx: '081' },
  { id: Yaku.FourKongs, points: 88, nameKo: '사공', nameZh: '四杠', nameEn: 'Four Kongs', descKo: '명공·암공 구분 없이 깡 4개 완성', voiceIdx: '082' },
  { id: Yaku.SevenShiftedPairs, points: 88, nameKo: '연칠대', nameZh: '连七对', nameEn: 'Seven Shifted Pairs', descKo: '한 무늬의 연속된 숫자 7개로 만든 7또이쯔', voiceIdx: '083' },
  { id: Yaku.ThirteenOrphans, points: 88, nameKo: '십삼요', nameZh: '十三幺', nameEn: 'Thirteen Orphans', descKo: '1·9 수패와 자패 13종 각 1장에 그중 1장을 더해 완성', voiceIdx: '084' },

  // 64점 (6종)
  { id: Yaku.AllTerminals, points: 64, nameKo: '청요구', nameZh: '清幺九', nameEn: 'All Terminals', descKo: '만·통·삭 1과 9 수패만으로 구성', voiceIdx: '072' },
  { id: Yaku.LittleFourWinds, points: 64, nameKo: '소사희', nameZh: '小四喜', nameEn: 'Little Four Winds', descKo: '풍패 3개 커쯔와 나머지 풍패 1개 머리', voiceIdx: '073' },
  { id: Yaku.LittleThreeDragons, points: 64, nameKo: '소삼원', nameZh: '小三元', nameEn: 'Little Three Dragons', descKo: '삼원패 2개 커쯔와 나머지 삼원패 1개 머리', voiceIdx: '074' },
  { id: Yaku.AllHonors, points: 64, nameKo: '자일색', nameZh: '字一色', nameEn: 'All Honors', descKo: '풍패와 삼원패 같은 자패만으로 구성', voiceIdx: '075' },
  { id: Yaku.FourConcealedPungs, points: 64, nameKo: '사암각', nameZh: '四暗刻', nameEn: 'Four Concealed Pungs', descKo: '암각 또는 암공 4개 완성', voiceIdx: '076' },
  { id: Yaku.PureTerminalChows, points: 64, nameKo: '일색쌍룡회', nameZh: '一色双龙会', nameEn: 'Pure Terminal Chows', descKo: '한 무늬 123·123·789·789 슌쯔와 같은 무늬 55 머리', voiceIdx: '077' },

  // 48점 (2종)
  { id: Yaku.QuadrupleChow, points: 48, nameKo: '일색사동순', nameZh: '一色四同顺', nameEn: 'Quadruple Chow', descKo: '같은 무늬 동일한 슌쯔 4개', voiceIdx: '070' },
  { id: Yaku.FourPureShiftedPungs, points: 48, nameKo: '일색사절고', nameZh: '一色四节高', nameEn: 'Four Pure Shifted Pungs', descKo: '같은 무늬 1씩 증가하는 연속 커쯔 4개', voiceIdx: '071' },

  // 32점 (3종)
  { id: Yaku.FourPureShiftedChows, points: 32, nameKo: '일색사보고', nameZh: '一色四步高', nameEn: 'Four Pure Shifted Chows', descKo: '같은 무늬 1 또는 2씩 증가하는 슌쯔 4개', voiceIdx: '067' },
  { id: Yaku.ThreeKongs, points: 32, nameKo: '삼공', nameZh: '三杠', nameEn: 'Three Kongs', descKo: '명공·암공 구분 없이 깡 3개 완성', voiceIdx: '068' },
  { id: Yaku.AllTerminalsAndHonors, points: 32, nameKo: '혼요구', nameZh: '混幺九', nameEn: 'All Terminals & Honors', descKo: '1·9 수패와 자패만으로 구성', voiceIdx: '069' },

  // 24점 (9종)
  { id: Yaku.SevenPairs, points: 24, nameKo: '칠대', nameZh: '七对', nameEn: 'Seven Pairs', descKo: '7개의 또이쯔로 완성하는 특수형', voiceIdx: '058' },
  { id: Yaku.GreaterHonorsAndKnittedTiles, points: 24, nameKo: '칠성불고', nameZh: '七星不靠', nameEn: 'Greater Honors & Knitted', descKo: '동남서북백발중 7종 전부와 서로 다른 3무늬 147·258·369 중 7장으로 완성', voiceIdx: '059' },
  { id: Yaku.AllEvenPungs, points: 24, nameKo: '전쌍각', nameZh: '全双刻', nameEn: 'All Even Pungs', descKo: '2·4·6·8 짝수 수패 커쯔와 머리로만 구성', voiceIdx: '060' },
  { id: Yaku.FullFlush, points: 24, nameKo: '청일색', nameZh: '清一色', nameEn: 'Full Flush', descKo: '한 종류의 수패만으로 구성', voiceIdx: '061' },
  { id: Yaku.PureTripleChow, points: 24, nameKo: '일색삼동순', nameZh: '一色三同顺', nameEn: 'Pure Triple Chow', descKo: '같은 무늬 동일한 슌쯔 3개', voiceIdx: '062' },
  { id: Yaku.PureShiftedPungs, points: 24, nameKo: '일색삼절고', nameZh: '一色三节高', nameEn: 'Pure Shifted Pungs', descKo: '같은 무늬 연속 숫자 커쯔 3개', voiceIdx: '063' },
  { id: Yaku.UpperTiles, points: 24, nameKo: '전대', nameZh: '全大', nameEn: 'Upper Tiles', descKo: '7·8·9 수패만으로 구성', voiceIdx: '064' },
  { id: Yaku.MiddleTiles, points: 24, nameKo: '전중', nameZh: '全中', nameEn: 'Middle Tiles', descKo: '4·5·6 수패만으로 구성', voiceIdx: '065' },
  { id: Yaku.LowerTiles, points: 24, nameKo: '전소', nameZh: '全小', nameEn: 'Lower Tiles', descKo: '1·2·3 수패만으로 구성', voiceIdx: '066' },

  // 16점 (6종)
  { id: Yaku.PureStraight, points: 16, nameKo: '청룡', nameZh: '清龙', nameEn: 'Pure Straight', descKo: '한 무늬로 123·456·789 슌쯔 완성', voiceIdx: '052' },
  { id: Yaku.ThreeSuitedTerminalChows, points: 16, nameKo: '삼색쌍룡회', nameZh: '三色双龙会', nameEn: 'Three-Suited Terminal Chows', descKo: '두 무늬의 123·789 슌쯔와 나머지 무늬 55 머리', voiceIdx: '053' },
  { id: Yaku.PureShiftedChows, points: 16, nameKo: '일색삼보고', nameZh: '一色三步高', nameEn: 'Pure Shifted Chows', descKo: '같은 무늬 1 또는 2씩 증가하는 슌쯔 3개', voiceIdx: '054' },
  { id: Yaku.AllFives, points: 16, nameKo: '전대오', nameZh: '全带五', nameEn: 'All Fives', descKo: '4개의 몸통과 머리 모두에 숫자 5가 포함', voiceIdx: '055' },
  { id: Yaku.TriplePung, points: 16, nameKo: '삼동각', nameZh: '三同刻', nameEn: 'Triple Pung', descKo: '만·통·삭 세 무늬 같은 숫자 커쯔 3개', voiceIdx: '056' },
  { id: Yaku.ThreeConcealedPungs, points: 16, nameKo: '삼암각', nameZh: '三暗刻', nameEn: 'Three Concealed Pungs', descKo: '암각 또는 암공 3개 완성', voiceIdx: '057' },

  // 12점 (5종)
  { id: Yaku.LesserHonorsAndKnittedTiles, points: 12, nameKo: '전불고', nameZh: '全不靠', nameEn: 'Lesser Honors & Knitted', descKo: '서로 다른 3무늬 147·258·369 패와 자패 중 중복 없이 14장으로 완성', voiceIdx: '048' },
  { id: Yaku.KnittedStraight, points: 12, nameKo: '조합룡', nameZh: '组合龙', nameEn: 'Knitted Straight', descKo: '서로 다른 3무늬 147·258·369 9장 조합에 1몸통과 1머리 완성', voiceIdx: '049' },
  { id: Yaku.UpperFour, points: 12, nameKo: '대우오', nameZh: '大于五', nameEn: 'Upper Four', descKo: '6·7·8·9 수패만으로 구성', voiceIdx: '085' },
  { id: Yaku.LowerFour, points: 12, nameKo: '소우오', nameZh: '小于五', nameEn: 'Lower Four', descKo: '1·2·3·4 수패만으로 구성', voiceIdx: '050' },
  { id: Yaku.BigThreeWinds, points: 12, nameKo: '삼풍각', nameZh: '三风刻', nameEn: 'Big Three Winds', descKo: '풍패 커쯔 3개 완성', voiceIdx: '051' },

  // 8점 (10종)
  { id: Yaku.MixedStraight, points: 8, nameKo: '화룡', nameZh: '花龙', nameEn: 'Mixed Straight', descKo: '만·통·삭 세 무늬에 걸쳐 123·456·789 슌쯔 완성', voiceIdx: '039' },
  { id: Yaku.ReversibleTiles, points: 8, nameKo: '추부도', nameZh: '推不倒', nameEn: 'Reversible Tiles', descKo: '상하 대칭인 1234589통·245689삭·백만으로 구성', voiceIdx: '040' },
  { id: Yaku.MixedTripleChow, points: 8, nameKo: '삼색삼동순', nameZh: '三色三同顺', nameEn: 'Mixed Triple Chow', descKo: '만·통·삭 세 무늬 같은 숫자 슌쯔 3개', voiceIdx: '041' },
  { id: Yaku.MixedShiftedPungs, points: 8, nameKo: '삼색삼절고', nameZh: '三色三节高', nameEn: 'Mixed Shifted Pungs', descKo: '만·통·삭 세 무늬 1씩 증가하는 커쯔 3개', voiceIdx: '042' },
  { id: Yaku.ChickenHand, points: 8, nameKo: '무번화', nameZh: '无番和', nameEn: 'Chicken Hand', descKo: '화패를 제외하고 단 하나의 역도 성립하지 않는 화료', voiceIdx: '043' },
  { id: Yaku.LastTileDraw, points: 8, nameKo: '묘수회춘', nameZh: '妙手回春', nameEn: 'Last Tile Draw', descKo: '패산의 마지막 패를 뽑아 쯔모화료', voiceIdx: '044' },
  { id: Yaku.LastTileClaim, points: 8, nameKo: '해저로월', nameZh: '海底捞月', nameEn: 'Last Tile Claim', descKo: '국 마지막에 버려진 패로 론화료', voiceIdx: '045' },
  { id: Yaku.OutWithReplacementTile, points: 8, nameKo: '공상개화', nameZh: '杠上开花', nameEn: 'Out with Replacement Tile', descKo: '깡 직후 뽑은 보충패로 쯔모화료 · 화패 보충은 자모로 계산', voiceIdx: '046' },
  { id: Yaku.RobbingTheKong, points: 8, nameKo: '창공화', nameZh: '抢杠和', nameEn: 'Robbing the Kong', descKo: '상대가 가깡을 선언한 패로 론화료', voiceIdx: '047' },
  { id: Yaku.TwoConcealedKongs, points: 8, nameKo: '쌍암공', nameZh: '双暗杠', nameEn: 'Two Concealed Kongs', descKo: '암공 2개 완성', voiceIdx: '038' },

  // 6점 (6종)
  { id: Yaku.AllPungs, points: 6, nameKo: '팽팽화', nameZh: '碰碰和', nameEn: 'All Pungs', descKo: '커쯔 4개와 머리 1개로 완성', voiceIdx: '032' },
  { id: Yaku.HalfFlush, points: 6, nameKo: '혼일색', nameZh: '混一色', nameEn: 'Half Flush', descKo: '한 종류의 수패와 자패만으로 구성', voiceIdx: '033' },
  { id: Yaku.MixedShiftedChows, points: 6, nameKo: '삼색삼보고', nameZh: '三色三步高', nameEn: 'Mixed Shifted Chows', descKo: '만·통·삭 세 무늬 1씩 증가하는 슌쯔 3개', voiceIdx: '034' },
  { id: Yaku.AllTypes, points: 6, nameKo: '오문제', nameZh: '五门齐', nameEn: 'All Types', descKo: '만·통·삭·풍패·삼원패 5종류가 모두 포함', voiceIdx: '035' },
  { id: Yaku.MeldedHand, points: 6, nameKo: '전구인', nameZh: '全求人', nameEn: 'Melded Hand', descKo: '4개 몸통을 모두 후로한 뒤 단기 대기로 론화료', voiceIdx: '036' },
  { id: Yaku.TwoDragonsPungs, points: 6, nameKo: '쌍전각', nameZh: '双箭刻', nameEn: 'Two Dragon Pungs', descKo: '삼원패 커쯔 2개 완성', voiceIdx: '037' },

  // 4점 (4종)
  { id: Yaku.OutsideHand, points: 4, nameKo: '전대요', nameZh: '全带幺', nameEn: 'Outside Hand', descKo: '모든 몸통과 머리에 1·9 수패 또는 자패 포함', voiceIdx: '028' },
  { id: Yaku.FullyConcealedHand, points: 4, nameKo: '불구인', nameZh: '不求人', nameEn: 'Fully Concealed Hand', descKo: '후로 없이 멘젠 상태에서 쯔모화료', voiceIdx: '029' },
  { id: Yaku.TwoMeldedKongs, points: 4, nameKo: '쌍명공', nameZh: '双明杠', nameEn: 'Two Melded Kongs', descKo: '명공 2개 또는 명공 1개와 암공 1개 완성', voiceIdx: '030' },
  { id: Yaku.LastTile, points: 4, nameKo: '화절장', nameZh: '和绝张', nameEn: 'Last Tile', descKo: '바닥과 후로에 3장이 이미 공개된 마지막 4번째 패로 화료', voiceIdx: '031' },

  // 2점 (10종)
  { id: Yaku.DragonPung, points: 2, nameKo: '전각', nameZh: '箭刻', nameEn: 'Dragon Pung', descKo: '백·발·중 중 1개 커쯔 완성', voiceIdx: '018' },
  { id: Yaku.PrevalentWind, points: 2, nameKo: '권풍각', nameZh: '圈风刻', nameEn: 'Prevalent Wind', descKo: '현재 장풍인 권풍과 일치하는 풍패 커쯔', voiceIdx: '019' },
  { id: Yaku.SeatWind, points: 2, nameKo: '문풍각', nameZh: '门风刻', nameEn: 'Seat Wind', descKo: '자신의 좌석 풍인 문풍과 일치하는 풍패 커쯔', voiceIdx: '020' },
  { id: Yaku.ConcealedHand, points: 2, nameKo: '문전청', nameZh: '门前清', nameEn: 'Concealed Hand', descKo: '후로 없이 멘젠 상태에서 론화료', voiceIdx: '021' },
  { id: Yaku.AllChows, points: 2, nameKo: '평화', nameZh: '平和', nameEn: 'All Chows', descKo: '4개 슌쯔와 수패 머리로 자패 없이 완성', voiceIdx: '022' },
  { id: Yaku.TileHog, points: 2, nameKo: '사귀일', nameZh: '四归一', nameEn: 'Tile Hog', descKo: '깡하지 않고 같은 패 4장을 손패와 후로에 모두 사용', voiceIdx: '023' },
  { id: Yaku.DoublePung, points: 2, nameKo: '쌍동각', nameZh: '双同刻', nameEn: 'Double Pung', descKo: '두 무늬 같은 숫자 커쯔 2개', voiceIdx: '024' },
  { id: Yaku.TwoConcealedPungs, points: 2, nameKo: '쌍암각', nameZh: '双暗刻', nameEn: 'Two Concealed Pungs', descKo: '암각 2개 완성', voiceIdx: '025' },
  { id: Yaku.ConcealedKong, points: 2, nameKo: '암공', nameZh: '暗杠', nameEn: 'Concealed Kong', descKo: '암공 1개 완성', voiceIdx: '026' },
  { id: Yaku.AllSimples, points: 2, nameKo: '단요', nameZh: '断幺', nameEn: 'All Simples', descKo: '1·9·자패 없이 2~8 중장패만으로 구성', voiceIdx: '027' },

  // 1점 (13종)
  { id: Yaku.PureDoubleChow, points: 1, nameKo: '일반고', nameZh: '一般高', nameEn: 'Pure Double Chow', descKo: '같은 무늬 동일한 슌쯔 2개', voiceIdx: '006' },
  { id: Yaku.MixedDoubleChow, points: 1, nameKo: '희상봉', nameZh: '喜相逢', nameEn: 'Mixed Double Chow', descKo: '다른 두 무늬 같은 숫자 슌쯔 2개', voiceIdx: '007' },
  { id: Yaku.ShortStraight, points: 1, nameKo: '연륙', nameZh: '连六', nameEn: 'Short Straight', descKo: '같은 무늬 연속 6장 슌쯔 2개', voiceIdx: '008' },
  { id: Yaku.TwoTerminalChows, points: 1, nameKo: '노소부', nameZh: '老少副', nameEn: 'Two Terminal Chows', descKo: '같은 무늬 123과 789 슌쯔 완성', voiceIdx: '009' },
  { id: Yaku.PungOfTerminalsOrHonors, points: 1, nameKo: '요구각', nameZh: '幺九刻', nameEn: 'Pung of Terminals/Honors', descKo: '1·9 수패 또는 권풍·문풍이 아닌 풍패 커쯔', voiceIdx: '010' },
  { id: Yaku.MeldedKong, points: 1, nameKo: '명공', nameZh: '明杠', nameEn: 'Melded Kong', descKo: '대명깡 또는 가깡 1개 완성', voiceIdx: '011' },
  { id: Yaku.OneVoidedSuit, points: 1, nameKo: '결일문', nameZh: '缺一门', nameEn: 'One Voided Suit', descKo: '만·통·삭 중 정확히 2무늬만 사용', voiceIdx: '012' },
  { id: Yaku.NoHonorTiles, points: 1, nameKo: '무자', nameZh: '无字', nameEn: 'No Honor Tiles', descKo: '자패 없이 수패만으로 구성', voiceIdx: '013' },
  { id: Yaku.EdgeWait, points: 1, nameKo: '변장', nameZh: '边张', nameEn: 'Edge Wait', descKo: '12에서 3 또는 89에서 7 단독 대기 화료', voiceIdx: '014' },
  { id: Yaku.ClosedWait, points: 1, nameKo: '간장', nameZh: '嵌张', nameEn: 'Closed Wait', descKo: '두 수 사이의 가운데 패 단독 대기 화료', voiceIdx: '015' },
  { id: Yaku.SingleWait, points: 1, nameKo: '단조장', nameZh: '单钓将', nameEn: 'Single Wait', descKo: '머리 단기 단독 대기 화료', voiceIdx: '016' },
  { id: Yaku.SelfDrawn, points: 1, nameKo: '자모', nameZh: '自摸', nameEn: 'Self-Drawn', descKo: '직접 뽑은 패로 쯔모화료', voiceIdx: '017' },
  { id: Yaku.FlowerTiles, points: 1, nameKo: '화패', nameZh: '花牌', nameEn: 'Flower Tiles', descKo: '공개한 화패 1장당 1점 · 최소 8점 계산에는 미포함', voiceIdx: '086' },
];

export const YAKU_INFO_MAP: ReadonlyMap<Yaku, YakuInfo> = new Map(
  YAKU_CATALOG.map((y) => [y.id, y]),
);

export const YAKU_POINT: Readonly<Record<Yaku, number>> = Object.fromEntries(
  YAKU_CATALOG.map((y) => [y.id, y.points]),
) as Record<Yaku, number>;

export const YAKUS_INCLUDING_PUNG_OF_TOH: ReadonlySet<Yaku> = new Set([
  Yaku.BigFourWinds,
  Yaku.NineGates,
  Yaku.AllTerminals,
  Yaku.AllHonors,
  Yaku.AllTerminalsAndHonors,
]);

export const EXCLUDED_YAKUS: Readonly<Partial<Record<Yaku, readonly Yaku[]>>> = {
  [Yaku.BigFourWinds]: [
    Yaku.BigThreeWinds,
    Yaku.AllPungs,
    Yaku.PrevalentWind,
    Yaku.SeatWind,
    Yaku.PungOfTerminalsOrHonors,
  ],
  [Yaku.BigThreeDragons]: [Yaku.TwoDragonsPungs, Yaku.DragonPung],
  [Yaku.NineGates]: [
    Yaku.FullFlush,
    Yaku.ConcealedHand,
    Yaku.PungOfTerminalsOrHonors,
    Yaku.HalfFlush,
    Yaku.NoHonorTiles,
  ],
  [Yaku.FourKongs]: [
    Yaku.SingleWait,
    Yaku.AllPungs,
    Yaku.MeldedKong,
    Yaku.ConcealedKong,
    Yaku.TwoMeldedKongs,
    Yaku.TwoConcealedKongs,
    Yaku.ThreeKongs,
  ],
  [Yaku.SevenShiftedPairs]: [
    Yaku.FullFlush,
    Yaku.ConcealedHand,
    Yaku.SingleWait,
    Yaku.HalfFlush,
    Yaku.SevenPairs,
    Yaku.OneVoidedSuit,
    Yaku.NoHonorTiles,
  ],
  [Yaku.ThirteenOrphans]: [
    Yaku.AllTypes,
    Yaku.ConcealedHand,
    Yaku.SingleWait,
    Yaku.AllTerminalsAndHonors,
  ],
  [Yaku.AllTerminals]: [
    Yaku.AllPungs,
    Yaku.OutsideHand,
    Yaku.PungOfTerminalsOrHonors,
    Yaku.NoHonorTiles,
    Yaku.AllTerminalsAndHonors,
  ],
  [Yaku.LittleFourWinds]: [Yaku.BigThreeWinds],
  [Yaku.LittleThreeDragons]: [Yaku.TwoDragonsPungs, Yaku.DragonPung],
  [Yaku.AllHonors]: [
    Yaku.AllPungs,
    Yaku.OutsideHand,
    Yaku.PungOfTerminalsOrHonors,
    Yaku.AllTerminalsAndHonors,
  ],
  [Yaku.FourConcealedPungs]: [
    Yaku.ThreeConcealedPungs,
    Yaku.TwoConcealedPungs,
    Yaku.AllPungs,
    Yaku.ConcealedHand,
  ],
  [Yaku.PureTerminalChows]: [
    Yaku.SevenPairs,
    Yaku.FullFlush,
    Yaku.AllChows,
    Yaku.NoHonorTiles,
    Yaku.PureDoubleChow,
    Yaku.TwoTerminalChows,
    Yaku.HalfFlush,
    Yaku.OneVoidedSuit,
  ],
  [Yaku.QuadrupleChow]: [Yaku.PureShiftedPungs, Yaku.TileHog, Yaku.PureDoubleChow],
  [Yaku.FourPureShiftedPungs]: [Yaku.PureTripleChow, Yaku.AllPungs],
  [Yaku.FourPureShiftedChows]: [Yaku.ShortStraight, Yaku.TwoTerminalChows],
  [Yaku.ThreeKongs]: [
    Yaku.MeldedKong,
    Yaku.ConcealedKong,
    Yaku.TwoMeldedKongs,
    Yaku.TwoConcealedKongs,
  ],
  [Yaku.AllTerminalsAndHonors]: [
    Yaku.AllPungs,
    Yaku.OutsideHand,
    Yaku.PungOfTerminalsOrHonors,
  ],
  [Yaku.SevenPairs]: [Yaku.ConcealedHand, Yaku.SingleWait],
  [Yaku.GreaterHonorsAndKnittedTiles]: [
    Yaku.AllTypes,
    Yaku.ConcealedHand,
    Yaku.LesserHonorsAndKnittedTiles,
  ],
  [Yaku.AllEvenPungs]: [Yaku.AllPungs, Yaku.AllSimples, Yaku.NoHonorTiles],
  [Yaku.FullFlush]: [Yaku.NoHonorTiles, Yaku.OneVoidedSuit, Yaku.HalfFlush],
  [Yaku.PureTripleChow]: [Yaku.PureShiftedPungs, Yaku.PureDoubleChow],
  [Yaku.PureShiftedPungs]: [Yaku.PureTripleChow],
  [Yaku.UpperTiles]: [Yaku.NoHonorTiles, Yaku.UpperFour],
  [Yaku.MiddleTiles]: [Yaku.NoHonorTiles, Yaku.AllSimples],
  [Yaku.LowerTiles]: [Yaku.NoHonorTiles, Yaku.LowerFour],
  [Yaku.ThreeSuitedTerminalChows]: [
    Yaku.AllChows,
    Yaku.NoHonorTiles,
    Yaku.MixedDoubleChow,
    Yaku.TwoTerminalChows,
  ],
  [Yaku.AllFives]: [Yaku.AllSimples, Yaku.NoHonorTiles],
  [Yaku.TriplePung]: [Yaku.DoublePung],
  [Yaku.ThreeConcealedPungs]: [Yaku.TwoConcealedPungs],
  [Yaku.LesserHonorsAndKnittedTiles]: [Yaku.AllTypes, Yaku.ConcealedHand],
  [Yaku.UpperFour]: [Yaku.NoHonorTiles],
  [Yaku.LowerFour]: [Yaku.NoHonorTiles],
  [Yaku.ReversibleTiles]: [Yaku.OneVoidedSuit],
  [Yaku.LastTileDraw]: [Yaku.SelfDrawn],
  [Yaku.OutWithReplacementTile]: [Yaku.SelfDrawn],
  [Yaku.RobbingTheKong]: [Yaku.LastTile],
  [Yaku.TwoConcealedKongs]: [
    Yaku.TwoMeldedKongs,
    Yaku.ConcealedKong,
    Yaku.TwoConcealedPungs,
  ],
  [Yaku.HalfFlush]: [Yaku.OneVoidedSuit],
  [Yaku.MeldedHand]: [Yaku.SingleWait],
  [Yaku.TwoDragonsPungs]: [Yaku.DragonPung],
  [Yaku.FullyConcealedHand]: [Yaku.SelfDrawn],
  [Yaku.TwoMeldedKongs]: [Yaku.MeldedKong],
  [Yaku.AllChows]: [Yaku.NoHonorTiles],
  [Yaku.AllSimples]: [Yaku.NoHonorTiles],
};
