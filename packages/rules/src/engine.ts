/**
 * Motor de regras do dominó de Manaus (backend/GAME_RULES.md).
 * Função pura: apply(estado, comando) -> novo estado + eventos. Roda no servidor (árbitro);
 * o aparelho nunca decide pontos nem valida jogadas.
 */
import { armEnd, openBoard, place, tablePoints, validArms } from './board.js';
import { defaultConfig, type RulesConfig } from './config.js';
import { nextRandom, shuffle } from './rng.js';
import {
  floor5,
  fullSet,
  isDouble,
  nextSeat,
  otherTeam,
  parseTileId,
  pips,
  sortHand,
  teamOf,
  tileId,
} from './tiles.js';
import type {
  ApplyResult,
  Arm,
  Command,
  GameEvent,
  HandState,
  MatchState,
  NextHandRule,
  Seat,
  Team,
  Tile,
} from './types.js';

const SEATS: Seat[] = [0, 1, 2, 3];
const ARM_ORDER: Arm[] = ['left', 'right', 'up', 'down'];

/** Cria uma partida e distribui a primeira mão (sai quem tem a carroça de sena). */
export function createMatch(seed: number, config: RulesConfig = defaultConfig): { state: MatchState; events: GameEvent[] } {
  const events: GameEvent[] = [];
  const state = {
    config,
    rng: seed >>> 0,
    scores: [0, 0],
    status: 'playing',
    winner: null,
    finishReason: null,
    nextHand: { kind: 'double-six' },
    version: 0,
  } as unknown as MatchState;
  dealHand(state, { kind: 'double-six' }, 1, events);
  return { state, events };
}

/** Distribui a mão a partir de mãos já definidas (usado em testes e na reconstrução de auditoria). */
export function createMatchWithHands(
  hands: Tile[][],
  rule: NextHandRule = { kind: 'double-six' },
  config: RulesConfig = defaultConfig,
  seed = 1,
): { state: MatchState; events: GameEvent[] } {
  const events: GameEvent[] = [];
  const state = {
    config,
    rng: seed >>> 0,
    scores: [0, 0],
    status: 'playing',
    winner: null,
    finishReason: null,
    nextHand: rule,
    version: 0,
  } as unknown as MatchState;
  setupHand(state, hands.map((h) => sortHand(h)), rule, 1, events);
  return { state, events };
}

function dealHand(state: MatchState, rule: NextHandRule, number: number, events: GameEvent[]): void {
  const [deck, rng] = shuffle(fullSet(), state.rng);
  state.rng = rng;
  const hands = SEATS.map((s) => sortHand(deck.slice(s * 7, s * 7 + 7)));
  setupHand(state, hands, rule, number, events);
}

function setupHand(state: MatchState, hands: Tile[][], rule: NextHandRule, number: number, events: GameEvent[]): void {
  const doublesDealt = hands.map((h) => h.filter(isDouble).length) as HandState['doublesDealt'];
  let starter: Seat;
  let requirement: HandState['requirement'];
  if (rule.kind === 'double-six') {
    starter = SEATS.find((s) => hands[s]!.some((t) => t.a === 6 && t.b === 6))!;
    requirement = 'double-six';
  } else {
    starter = rule.seat;
    requirement = 'any-double';
  }
  state.hand = {
    number,
    hands,
    starter,
    turn: starter,
    requirement,
    board: null,
    phase: 'playing',
    firstActionDone: [false, false, false, false],
    fiveChoiceDone: [false, false, false, false],
    dealRule: rule,
    doublesDealt,
    fourDoubles: null,
    pendingCount: null,
    galo: null,
    handPoints: [0, 0],
  };
  events.push({ type: 'HAND_DEALT', hand: number, starter, requirement });
  if (rule.kind === 'winner' && doublesDealt[starter] === 0) {
    // Saída sem carroça: perde a vez e a dupla adversária ganha os pontos.
    const to = otherTeam(teamOf(starter));
    addPoints(state, to, state.config.openingWithoutDouble, 'saída sem carroça', events);
    events.push({ type: 'OPENING_WITHOUT_DOUBLE', seat: starter, points: state.config.openingWithoutDouble, to });
    state.hand.turn = nextSeat(starter);
    state.hand.requirement = 'any'; // premissa: o próximo jogador sai com qualquer pedra
  }
}

function addPoints(state: MatchState, team: Team, points: number, reason: string, events: GameEvent[]): void {
  if (points <= 0) return;
  state.scores[team] += points;
  state.hand.handPoints[team] += points;
  events.push({ type: 'POINTS', to: team, points, reason });
}

function meetsRequirement(t: Tile, req: HandState['requirement']): boolean {
  if (req === 'double-six') return t.a === 6 && t.b === 6;
  if (req === 'any-double') return isDouble(t);
  return true;
}

/** Jogadas legais do assento, na ordem usada pelo tempo esgotado (mão ordenada, braços esquerda→direita→bucho). */
export function legalPlays(state: MatchState, seat: Seat): { tile: Tile; arm: Arm | 'opening' }[] {
  const hand = state.hand;
  const mine = sortHand(hand.hands[seat]!);
  if (!hand.board) {
    return mine.filter((t) => meetsRequirement(t, hand.requirement)).map((t) => ({ tile: t, arm: 'opening' as const }));
  }
  const out: { tile: Tile; arm: Arm }[] = [];
  for (const t of mine) {
    for (const arm of validArms(hand.board, t, state.config.buchoAfterBothSides)) out.push({ tile: t, arm });
  }
  return out;
}

export function hasPlayable(state: MatchState, seat: Seat): boolean {
  return legalPlays(state, seat).length > 0;
}

function countOptions(state: MatchState, truePoints: number): number[] {
  let pool: number[];
  if (truePoints === 0) pool = [5, 10, 15, 20, 25];
  else pool = [truePoints - 10, truePoints - 5, truePoints + 5, truePoints + 10, 0].filter((v) => v >= 0 && v !== truePoints);
  const [shuffledPool, rng1] = shuffle(Array.from(new Set(pool)), state.rng);
  const options = [truePoints, ...shuffledPool.slice(0, 3)];
  const [shuffled, rng2] = shuffle(options, rng1);
  state.rng = rng2;
  return shuffled;
}

function expirePendingCount(state: MatchState, actingSeat: Seat | null, events: GameEvent[]): void {
  const p = state.hand.pendingCount;
  if (!p) return;
  if (actingSeat !== null && p.seat === actingSeat) return;
  events.push({ type: 'COUNT_EXPIRED', seat: p.seat, lostPoints: p.truePoints });
  state.hand.pendingCount = null;
}

function awardPass(state: MatchState, passer: Seat, events: GameEvent[]): void {
  const to = otherTeam(teamOf(passer));
  addPoints(state, to, state.config.simplePass, 'passe simples', events);
  events.push({ type: 'PASS_POINTS', seat: passer, points: state.config.simplePass, to });
}

/** Alguém jogou depois de quem podia cantar galo: o galo não aconteceu. */
function breakGalo(state: MatchState, events: GameEvent[]): void {
  const g = state.hand.galo;
  if (!g) return;
  if (g.called) {
    const to = otherTeam(teamOf(g.seat));
    addPoints(state, to, state.config.galoFalseCall, 'galo cantado sem acontecer', events);
    events.push({ type: 'GALO_RESOLVED', seat: g.seat, happened: false, called: true, points: state.config.galoFalseCall, to });
  }
  for (const passer of g.heldPassers) awardPass(state, passer, events);
  state.hand.galo = null;
}

function finishMatch(state: MatchState, winner: Team, reason: string, events: GameEvent[]): void {
  state.status = 'finished';
  state.winner = winner;
  state.finishReason = reason;
  events.push({ type: 'MATCH_FINISHED', winner, reason });
}

function doPlay(state: MatchState, seat: Seat, t: Tile, armIn: Arm | undefined, announce: boolean, auto: boolean, events: GameEvent[]): string | null {
  const hand = state.hand;
  const idx = hand.hands[seat]!.findIndex((h) => h.a === t.a && h.b === t.b);
  if (idx < 0) return 'tile-not-in-hand';

  let arm: Arm | 'opening';
  if (!hand.board) {
    if (!meetsRequirement(t, hand.requirement)) return 'opening-requirement';
    arm = 'opening';
  } else {
    const arms = validArms(hand.board, t, state.config.buchoAfterBothSides);
    if (arms.length === 0) return 'tile-does-not-fit';
    if (armIn) {
      if (!arms.includes(armIn)) return 'arm-not-valid';
      arm = armIn;
    } else {
      const distinctEnds = new Set(arms.map((a) => armEnd(hand.board!, a)));
      if (arms.length > 1 && distinctEnds.size > 1 && !auto) return 'arm-required';
      arm = arms[0]!;
    }
  }

  if (announce) {
    if (hand.firstActionDone[seat] || hand.doublesDealt[seat] !== 4 || hand.fourDoubles) return 'four-doubles-not-allowed';
  }

  // Comando válido: efeitos colaterais a partir daqui.
  expirePendingCount(state, seat, events);
  breakGalo(state, events);

  if (announce) {
    hand.fourDoubles = { seat, played: 0, awarded: false };
    events.push({ type: 'FOUR_DOUBLES_ANNOUNCED', seat });
  }

  hand.board = arm === 'opening' ? openBoard(t) : place(hand.board!, t, arm);
  hand.hands[seat] = hand.hands[seat]!.filter((_, i) => i !== idx);
  hand.firstActionDone[seat] = true;
  events.push({ type: 'TILE_PLAYED', seat, tile: tileId(t), arm, auto });

  const fd = hand.fourDoubles;
  if (fd && fd.seat === seat && isDouble(t)) {
    fd.played += 1;
    if (fd.played === 4 && !fd.awarded) {
      fd.awarded = true;
      const to = teamOf(seat);
      addPoints(state, to, state.config.fourDoubles, '4 carroças', events);
      events.push({ type: 'FOUR_DOUBLES_COMPLETED', seat, points: state.config.fourDoubles, to });
    }
  }

  const truePoints = tablePoints(hand.board);
  if (state.config.autoScoring) {
    // Modo automático: os pontos da mesa vão direto para a dupla de quem jogou.
    addPoints(state, teamOf(seat), truePoints, 'pontos da mesa', events);
    events.push({ type: 'COUNT_CHOSEN', seat, chosen: truePoints, truePoints, correct: true, auto: true });
  } else {
    // Modo manual: toda jogada abre a contagem por múltipla escolha, mesmo sem pontos.
    hand.pendingCount = { seat, truePoints, options: countOptions(state, truePoints) };
    events.push({ type: 'COUNT_OFFERED', seat });
  }

  if (hand.hands[seat]!.length === 0) {
    endHandDomino(state, seat, t, events);
    return null;
  }
  if (SEATS.every((s) => !hasPlayable(state, s))) {
    endHandBlocked(state, events);
    return null;
  }
  hand.galo = { seat, called: false, windowOpen: true, passes: 0, heldPassers: [] };
  hand.turn = nextSeat(seat);
  return null;
}

function doPass(state: MatchState, seat: Seat, auto: boolean, events: GameEvent[]): string | null {
  const hand = state.hand;
  if (!hand.board) return 'cannot-pass-at-opening';
  // Modo automático: só o árbitro passa, e só quando não há pedra que encaixe.
  if (!auto && state.config.autoScoring && hasPlayable(state, seat)) return 'has-playable';
  if (!auto && hasPlayable(state, seat)) {
    expirePendingCount(state, seat, events);
    const loser = teamOf(seat);
    events.push({ type: 'PASSED', seat, auto });
    events.push({ type: 'ILLEGAL_PASS', seat, loser });
    finishMatch(state, otherTeam(loser), 'passou com pedra na mão', events);
    return null;
  }
  expirePendingCount(state, seat, events);
  hand.firstActionDone[seat] = true;
  events.push({ type: 'PASSED', seat, auto });

  const g = hand.galo;
  if (g && g.seat !== seat) {
    g.windowOpen = false;
    g.passes += 1;
    if (state.config.galoReplacesPasses) g.heldPassers.push(seat);
    else awardPass(state, seat, events);
    if (g.passes === 3) {
      const caller = g.seat;
      if (g.called || state.config.autoScoring) {
        const to = teamOf(caller);
        addPoints(state, to, state.config.galo, 'galo', events);
        events.push({ type: 'GALO_RESOLVED', seat: caller, happened: true, called: g.called, points: state.config.galo, to });
      } else {
        const to = otherTeam(teamOf(caller));
        addPoints(state, to, state.config.galoMissed, 'galo não cantado', events);
        events.push({ type: 'GALO_RESOLVED', seat: caller, happened: true, called: false, points: state.config.galoMissed, to });
      }
      hand.galo = null;
    }
  } else {
    awardPass(state, seat, events);
  }
  hand.turn = nextSeat(seat);
  return null;
}

function endHandDomino(state: MatchState, seat: Seat, last: Tile, events: GameEvent[]): void {
  const hand = state.hand;
  const team = teamOf(seat);
  const opponents = SEATS.filter((s) => teamOf(s) !== team);
  const raw = opponents.reduce<number>((n, s) => n + hand.hands[s]!.reduce((m, t) => m + pips(t), 0), 0);
  const garage = floor5(raw);
  const bonus = isDouble(last) ? state.config.dominoWithDouble : 0;
  addPoints(state, team, bonus, 'batida de carroça', events);
  addPoints(state, team, garage, 'garagem', events);
  events.push({ type: 'DOMINO', seat, withDouble: isDouble(last), garage, doubleBonus: bonus, to: team });
  hand.phase = 'ended';
  hand.galo = null;
  state.nextHand = { kind: 'winner', seat };
}

function endHandBlocked(state: MatchState, events: GameEvent[]): void {
  const hand = state.hand;
  const sums: [number, number] = [0, 0];
  for (const s of SEATS) sums[teamOf(s)] += hand.hands[s]!.reduce((m, t) => m + pips(t), 0);
  let winner: Team | null = null;
  let points = 0;
  if (sums[0] !== sums[1]) {
    winner = sums[0] < sums[1] ? 0 : 1;
    points = floor5(sums[otherTeam(winner)]);
    addPoints(state, winner, points, 'jogo fechado', events);
  }
  events.push({ type: 'BLOCKED', sums, winner, points });
  hand.phase = 'ended';
  hand.galo = null;
  // Empate: recomeça com a carroça de sena (regulamento). Com vencedor: premissa configurável.
  const winnerStarter = winner === null ? null : SEATS.find((s) => teamOf(s) === winner && s === hand.starter) ?? null;
  state.nextHand = state.config.afterBlockedStartsWithDoubleSix || winnerStarter === null
    ? { kind: 'double-six' }
    : { kind: 'winner', seat: winnerStarter };
}

/** Aplica um comando. Nunca altera o estado recebido. */
export function apply(prev: MatchState, cmd: Command): ApplyResult {
  if (prev.status === 'finished') return { ok: false, error: 'match-finished' };
  const state: MatchState = structuredClone(prev);
  const hand = state.hand;
  const events: GameEvent[] = [];
  let error: string | null = null;

  switch (cmd.type) {
    case 'PLAY': {
      if (hand.phase !== 'playing') return { ok: false, error: 'hand-ended' };
      if (cmd.seat !== hand.turn) return { ok: false, error: 'not-your-turn' };
      const t = parseTileId(cmd.tile);
      if (!t) return { ok: false, error: 'bad-tile' };
      error = doPlay(state, cmd.seat, t, cmd.arm, cmd.announceFourDoubles === true, false, events);
      break;
    }
    case 'PASS': {
      if (hand.phase !== 'playing') return { ok: false, error: 'hand-ended' };
      if (cmd.seat !== hand.turn) return { ok: false, error: 'not-your-turn' };
      error = doPass(state, cmd.seat, false, events);
      break;
    }
    case 'TIMEOUT': {
      if (hand.phase !== 'playing') return { ok: false, error: 'hand-ended' };
      if (cmd.seat !== hand.turn) return { ok: false, error: 'not-your-turn' };
      const plays = legalPlays(state, cmd.seat);
      const first = plays[0];
      if (first) error = doPlay(state, cmd.seat, first.tile, first.arm === 'opening' ? undefined : first.arm, false, true, events);
      else error = doPass(state, cmd.seat, true, events);
      break;
    }
    case 'CALL_GALO': {
      if (hand.phase !== 'playing') return { ok: false, error: 'hand-ended' };
      if (state.config.autoScoring) return { ok: false, error: 'galo-automatico' };
      const g = hand.galo;
      if (g && g.seat === cmd.seat && g.called) return { ok: false, error: 'galo-already-called' };
      if (g && g.seat === cmd.seat && g.windowOpen) {
        g.called = true;
        events.push({ type: 'GALO_CALLED', seat: cmd.seat });
      } else {
        const to = otherTeam(teamOf(cmd.seat));
        addPoints(state, to, state.config.galoFalseCall, 'galo sem ter dado galo', events);
        events.push({ type: 'GALO_FALSE_CALL', seat: cmd.seat, points: state.config.galoFalseCall, to });
      }
      break;
    }
    case 'CHOOSE_COUNT': {
      const p = hand.pendingCount;
      if (!p || p.seat !== cmd.seat) return { ok: false, error: 'no-count-pending' };
      const chosen = p.options[cmd.optionIndex];
      if (chosen === undefined) return { ok: false, error: 'bad-option' };
      const correct = chosen === p.truePoints;
      const team = teamOf(cmd.seat);
      addPoints(state, team, p.truePoints, 'pontos da mesa', events);
      if (!correct) addPoints(state, otherTeam(team), chosen, 'contagem errada', events);
      events.push({ type: 'COUNT_CHOSEN', seat: cmd.seat, chosen, truePoints: p.truePoints, correct });
      hand.pendingCount = null;
      break;
    }
    case 'CHOOSE_FIVE_DOUBLES': {
      if (hand.phase !== 'playing') return { ok: false, error: 'hand-ended' };
      if (cmd.seat !== hand.turn) return { ok: false, error: 'not-your-turn' };
      if (hand.doublesDealt[cmd.seat] < 5) return { ok: false, error: 'not-five-doubles' };
      if (hand.firstActionDone[cmd.seat] || hand.fiveChoiceDone[cmd.seat]) return { ok: false, error: 'five-doubles-window-closed' };
      if (cmd.choice === 'points') {
        hand.fiveChoiceDone[cmd.seat] = true;
        addPoints(state, teamOf(cmd.seat), state.config.fiveDoubles, '5 carroças', events);
        events.push({ type: 'FIVE_DOUBLES_CHOICE', seat: cmd.seat, choice: 'points', points: state.config.fiveDoubles });
      } else {
        events.push({ type: 'FIVE_DOUBLES_CHOICE', seat: cmd.seat, choice: 'reshuffle', points: 0 });
        expirePendingCount(state, null, events);
        dealHand(state, hand.dealRule, hand.number, events);
      }
      break;
    }
    case 'EXPIRE_COUNT': {
      if (!hand.pendingCount) return { ok: false, error: 'no-count-pending' };
      expirePendingCount(state, null, events);
      break;
    }
    case 'START_NEXT_HAND': {
      if (hand.phase !== 'ended') return { ok: false, error: 'hand-not-ended' };
      expirePendingCount(state, null, events);
      const [s0, s1] = state.scores;
      const target = state.config.targetScore;
      if ((s0 >= target || s1 >= target) && s0 !== s1) {
        finishMatch(state, s0 > s1 ? 0 : 1, 'atingiu 200 pontos', events);
      } else {
        dealHand(state, state.nextHand, hand.number + 1, events);
      }
      break;
    }
  }

  if (error) return { ok: false, error };
  state.version += 1;
  return { ok: true, state, events };
}

/** Sorteio de semente segura para o servidor. */
export function secureSeed(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0]!;
}

export { nextRandom };
