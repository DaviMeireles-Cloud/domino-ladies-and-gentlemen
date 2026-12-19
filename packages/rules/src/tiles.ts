import type { Seat, Team, Tile } from './types.js';

export function tile(a: number, b: number): Tile {
  return a <= b ? { a, b } : { a: b, b: a };
}

export function tileId(t: Tile): string {
  return `${t.a}-${t.b}`;
}

export function parseTileId(id: string): Tile | null {
  const m = /^([0-6])-([0-6])$/.exec(id);
  if (!m) return null;
  return tile(Number(m[1]), Number(m[2]));
}

export function isDouble(t: Tile): boolean {
  return t.a === t.b;
}

export function pips(t: Tile): number {
  return t.a + t.b;
}

/** As 28 pedras do jogo tradicional (0-0 a 6-6). */
export function fullSet(): Tile[] {
  const set: Tile[] = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) set.push({ a, b });
  return set;
}

export function teamOf(seat: Seat): Team {
  return (seat % 2) as Team;
}

export function otherTeam(team: Team): Team {
  return (1 - team) as Team;
}

export function nextSeat(seat: Seat): Seat {
  return ((seat + 1) % 4) as Seat;
}

/** Arredonda para baixo ao múltiplo de 5 (ex.: 24 vira 20). */
export function floor5(n: number): number {
  return Math.floor(n / 5) * 5;
}

export function sortHand(hand: Tile[]): Tile[] {
  return hand.slice().sort((x, y) => x.a - y.a || x.b - y.b);
}
