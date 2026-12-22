/** Tipos do motor de regras. Os nomes ficam em inglês; a documentação, em português. */

export type Seat = 0 | 1 | 2 | 3;
export type Team = 0 | 1;
export type Arm = 'left' | 'right' | 'up' | 'down';

/** Pedra normalizada: a <= b. */
export interface Tile {
  readonly a: number;
  readonly b: number;
}

/** Pedra colocada na mesa, orientada: `inner` encosta na pedra anterior, `outer` é a nova ponta. */
export interface PlacedTile {
  readonly inner: number;
  readonly outer: number;
}

export interface Board {
  /** Pedra de saída da mão. */
  readonly opening: Tile;
  /** A saída é carroça: é o bucho, o único que pode ser furado. */
  readonly openingIsDouble: boolean;
  readonly arms: Record<Arm, PlacedTile[]>;
}

export type OpeningRequirement = 'double-six' | 'any-double' | 'any';

export interface PendingCount {
  readonly seat: Seat;
  readonly truePoints: number;
  /** 4 alternativas em ordem sorteada; 0 significa "sem pontos". */
  readonly options: number[];
}

export interface GaloWatch {
  /** Quem jogou por último e pode cantar o galo. */
  readonly seat: Seat;
  called: boolean;
  /** Aberta até o próximo jogador agir. */
  windowOpen: boolean;
  passes: number;
  /** Passes guardados para pontuar só se o galo não se completar. */
  heldPassers: Seat[];
}

export interface HandState {
  number: number;
  hands: Tile[][];
  starter: Seat;
  turn: Seat;
  requirement: OpeningRequirement;
  board: Board | null;
  phase: 'playing' | 'ended';
  firstActionDone: [boolean, boolean, boolean, boolean];
  fiveChoiceDone: [boolean, boolean, boolean, boolean];
  /** Regra usada para distribuir esta mão (reusada se houver reembaralhamento). */
  dealRule: NextHandRule;
  /** Quantidade de carroças recebidas por assento na distribuição. */
  doublesDealt: [number, number, number, number];
  fourDoubles: { seat: Seat; played: number; awarded: boolean } | null;
  pendingCount: PendingCount | null;
  galo: GaloWatch | null;
  /** Pontos de cada dupla nesta mão (para o resumo). */
  handPoints: [number, number];
}

export type NextHandRule =
  | { kind: 'double-six' }
  | { kind: 'winner'; seat: Seat };

export interface MatchState {
  config: import('./config.js').RulesConfig;
  rng: number;
  scores: [number, number];
  status: 'playing' | 'finished';
  winner: Team | null;
  finishReason: string | null;
  hand: HandState;
  nextHand: NextHandRule;
  version: number;
}

export type Command =
  | { type: 'PLAY'; seat: Seat; tile: string; arm?: Arm; announceFourDoubles?: boolean }
  | { type: 'PASS'; seat: Seat }
  | { type: 'CALL_GALO'; seat: Seat }
  | { type: 'CHOOSE_COUNT'; seat: Seat; optionIndex: number }
  | { type: 'CHOOSE_FIVE_DOUBLES'; seat: Seat; choice: 'points' | 'reshuffle' }
  | { type: 'TIMEOUT'; seat: Seat }
  | { type: 'EXPIRE_COUNT' }
  | { type: 'START_NEXT_HAND' };

export type GameEvent =
  | { type: 'HAND_DEALT'; hand: number; starter: Seat; requirement: OpeningRequirement }
  | { type: 'OPENING_WITHOUT_DOUBLE'; seat: Seat; points: number; to: Team }
  | { type: 'TILE_PLAYED'; seat: Seat; tile: string; arm: Arm | 'opening'; auto: boolean }
  | { type: 'PASSED'; seat: Seat; auto: boolean }
  | { type: 'PASS_POINTS'; seat: Seat; points: number; to: Team }
  | { type: 'ILLEGAL_PASS'; seat: Seat; loser: Team }
  | { type: 'COUNT_OFFERED'; seat: Seat }
  | { type: 'COUNT_CHOSEN'; seat: Seat; chosen: number; truePoints: number; correct: boolean; auto?: boolean }
  | { type: 'COUNT_EXPIRED'; seat: Seat; lostPoints: number }
  | { type: 'GALO_CALLED'; seat: Seat }
  | { type: 'GALO_RESOLVED'; seat: Seat; happened: boolean; called: boolean; points: number; to: Team }
  | { type: 'GALO_FALSE_CALL'; seat: Seat; points: number; to: Team }
  | { type: 'FOUR_DOUBLES_ANNOUNCED'; seat: Seat }
  | { type: 'FOUR_DOUBLES_COMPLETED'; seat: Seat; points: number; to: Team }
  | { type: 'FIVE_DOUBLES_CHOICE'; seat: Seat; choice: 'points' | 'reshuffle'; points: number }
  | { type: 'DOMINO'; seat: Seat; withDouble: boolean; garage: number; doubleBonus: number; to: Team }
  | { type: 'BLOCKED'; sums: [number, number]; winner: Team | null; points: number }
  | { type: 'POINTS'; to: Team; points: number; reason: string }
  | { type: 'MATCH_FINISHED'; winner: Team; reason: string };

export type ApplyResult =
  | { ok: true; state: MatchState; events: GameEvent[] }
  | { ok: false; error: string };
