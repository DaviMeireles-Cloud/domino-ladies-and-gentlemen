import type { Arm, Board, PlacedTile, Tile } from './types.js';
import { isDouble } from './tiles.js';

const ARMS: Arm[] = ['left', 'right', 'up', 'down'];

export function openBoard(opening: Tile): Board {
  return {
    opening,
    openingIsDouble: isDouble(opening),
    arms: { left: [], right: [], up: [], down: [] },
  };
}

function last(arm: PlacedTile[]): PlacedTile | undefined {
  return arm[arm.length - 1];
}

/** Valor da ponta de um braço (o número em que a próxima pedra precisa encaixar). */
export function armEnd(board: Board, arm: Arm): number {
  const tail = last(board.arms[arm]);
  if (tail) return tail.outer;
  if (arm === 'left') return board.opening.a;
  if (arm === 'right') return board.opening.b;
  return board.opening.a; // up/down só existem no bucho (carroça): a === b
}

/** Braços abertos para jogar. O bucho só pode ser furado na carroça de saída. */
export function openArms(board: Board, buchoAfterBothSides: boolean): Arm[] {
  const arms: Arm[] = ['left', 'right'];
  if (board.openingIsDouble) {
    const sidesReady = board.arms.left.length > 0 && board.arms.right.length > 0;
    if (!buchoAfterBothSides || sidesReady) arms.push('up', 'down');
  }
  return arms;
}

export function fits(t: Tile, end: number): boolean {
  return t.a === end || t.b === end;
}

export function validArms(board: Board, t: Tile, buchoAfterBothSides: boolean): Arm[] {
  return openArms(board, buchoAfterBothSides).filter((arm) => fits(t, armEnd(board, arm)));
}

export function place(board: Board, t: Tile, arm: Arm): Board {
  const end = armEnd(board, arm);
  const placed: PlacedTile = t.a === end ? { inner: t.a, outer: t.b } : { inner: t.b, outer: t.a };
  return { ...board, arms: { ...board.arms, [arm]: [...board.arms[arm], placed] } };
}

/**
 * Soma das pontas. Carroça na ponta conta os dois lados (carroça de 5 vale 10).
 * Com só a saída na mesa, conta a pedra inteira. Lado do bucho ainda sem pedra conta a carroça inteira.
 */
export function endsSum(board: Board): number {
  const tilesOnArms = ARMS.reduce((n, a) => n + board.arms[a].length, 0);
  const o = board.opening;
  if (tilesOnArms === 0) return o.a + o.b;
  let sum = 0;
  for (const arm of ['left', 'right'] as Arm[]) {
    const tail = last(board.arms[arm]);
    if (tail) sum += tail.inner === tail.outer ? tail.outer * 2 : tail.outer;
    else sum += board.openingIsDouble ? o.a * 2 : arm === 'left' ? o.a : o.b;
  }
  for (const arm of ['up', 'down'] as Arm[]) {
    const tail = last(board.arms[arm]);
    if (tail) sum += tail.inner === tail.outer ? tail.outer * 2 : tail.outer;
  }
  return sum;
}

/** Pontos da mesa: a soma das pontas quando dá múltiplo de 5 (e maior que zero). */
export function tablePoints(board: Board): number {
  const s = endsSum(board);
  return s > 0 && s % 5 === 0 ? s : 0;
}

export function tilesOnBoard(board: Board): number {
  return 1 + ARMS.reduce((n, a) => n + board.arms[a].length, 0);
}
