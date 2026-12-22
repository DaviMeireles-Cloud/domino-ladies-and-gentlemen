/**
 * O que cada aparelho pode ver. O servidor envia só isto: as pedras dos outros jogadores
 * e o valor correto da contagem nunca saem do servidor.
 */
import { endsSum, openArms } from './board.js';
import { hasPlayable } from './engine.js';
import { teamOf, tileId } from './tiles.js';
import type { Board, MatchState, Seat } from './types.js';

export interface PublicView {
  version: number;
  status: MatchState['status'];
  winner: MatchState['winner'];
  scores: [number, number];
  hand: {
    number: number;
    phase: 'playing' | 'ended';
    turn: number;
    starter: number;
    requirement: string;
    board: Board | null;
    openArms: string[];
    endsSumVisible: boolean;
    tilesLeft: [number, number, number, number];
    galoWindowSeat: number | null;
    countPendingSeat: number | null;
  };
  turnSeconds: number;
  autoScoring: boolean;
}

export interface PlayerView extends PublicView {
  seat: Seat;
  team: 0 | 1;
  myTiles: string[];
  /** Alternativas da contagem, sem indicar a correta. */
  countOptions: number[] | null;
  canAnnounceFourDoubles: boolean;
  canChooseFiveDoubles: boolean;
  canCallGalo: boolean;
  hasPlayable: boolean;
}

export function publicView(state: MatchState): PublicView {
  const h = state.hand;
  return {
    version: state.version,
    status: state.status,
    winner: state.winner,
    scores: [state.scores[0], state.scores[1]],
    hand: {
      number: h.number,
      phase: h.phase,
      turn: h.turn,
      starter: h.starter,
      requirement: h.requirement,
      board: h.board ? structuredClone(h.board) : null,
      openArms: h.board ? openArms(h.board, state.config.buchoAfterBothSides) : [],
      endsSumVisible: false, // o jogador precisa contar sozinho
      tilesLeft: h.hands.map((x) => x.length) as [number, number, number, number],
      galoWindowSeat: h.galo && h.galo.windowOpen ? h.galo.seat : null,
      countPendingSeat: h.pendingCount ? h.pendingCount.seat : null,
    },
    turnSeconds: state.config.turnSeconds,
    autoScoring: state.config.autoScoring,
  };
}

export function playerView(state: MatchState, seat: Seat): PlayerView {
  const h = state.hand;
  const base = publicView(state);
  const myTurn = h.phase === 'playing' && h.turn === seat;
  return {
    ...base,
    seat,
    team: teamOf(seat),
    myTiles: h.hands[seat]!.map(tileId),
    countOptions: h.pendingCount && h.pendingCount.seat === seat ? h.pendingCount.options.slice() : null,
    canAnnounceFourDoubles: myTurn && !h.firstActionDone[seat] && h.doublesDealt[seat] === 4 && !h.fourDoubles,
    canChooseFiveDoubles: myTurn && !h.firstActionDone[seat] && !h.fiveChoiceDone[seat] && h.doublesDealt[seat] >= 5,
    canCallGalo: h.phase === 'playing' && !state.config.autoScoring,
    hasPlayable: myTurn && hasPlayable(state, seat),
  };
}

/** Para depuração no servidor; nunca enviar ao cliente. */
export function debugEndsSum(state: MatchState): number | null {
  return state.hand.board ? endsSum(state.hand.board) : null;
}
