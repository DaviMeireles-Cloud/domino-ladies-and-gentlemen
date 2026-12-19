import { apply } from '../src/engine.js';
import { tile } from '../src/tiles.js';
import type { Command, GameEvent, MatchState, Tile } from '../src/types.js';

export const T = (id: string): Tile => {
  const [a, b] = id.split('-').map(Number);
  return tile(a!, b!);
};

export const hands = (...seats: string[][]): Tile[][] => seats.map((s) => s.map(T));

/** Mãos do jogo completo (28 pedras) usadas em vários testes. */
export const STANDARD = hands(
  ['6-6', '5-5', '0-1', '0-2', '0-3', '0-4', '0-5'],
  ['5-6', '4-6', '3-6', '1-1', '1-2', '1-3', '1-4'],
  ['2-6', '1-6', '0-6', '2-2', '2-3', '2-4', '1-5'],
  ['4-5', '3-5', '2-5', '3-3', '3-4', '4-4', '0-0'],
);

/** Jogador 0 tem todas as pedras de 6; ninguém mais tem 6 (gera galo). */
export const ALL_SIXES = hands(
  ['6-6', '5-6', '4-6', '3-6', '2-6', '1-6', '0-6'],
  ['0-0', '0-1', '0-2', '0-3', '0-4', '0-5', '1-1'],
  ['1-2', '1-3', '1-4', '1-5', '2-2', '2-3', '2-4'],
  ['2-5', '3-3', '3-4', '3-5', '4-4', '4-5', '5-5'],
);

export function run(state: MatchState, cmd: Command): { state: MatchState; events: GameEvent[] } {
  const r = apply(state, cmd);
  if (!r.ok) throw new Error(`comando recusado: ${r.error} (${JSON.stringify(cmd)})`);
  return { state: r.state, events: r.events };
}

export function runAll(state: MatchState, cmds: Command[]): { state: MatchState; events: GameEvent[] } {
  let s = state;
  const all: GameEvent[] = [];
  for (const c of cmds) {
    const r = run(s, c);
    s = r.state;
    all.push(...r.events);
  }
  return { state: s, events: all };
}

export function wrongOptionIndex(state: MatchState): number {
  const p = state.hand.pendingCount!;
  return p.options.findIndex((v) => v !== p.truePoints);
}

export function correctOptionIndex(state: MatchState): number {
  const p = state.hand.pendingCount!;
  return p.options.indexOf(p.truePoints);
}
