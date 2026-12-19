/**
 * Posição das pedras na mesa, vista de cima (unidades: 1 = largura de uma pedra).
 *
 * Cada braço anda em linha reta e, ao chegar na borda, faz uma curva em "L" e volta na
 * fileira de baixo (ou de cima), como na mesa de verdade. Cada braço fica num quadrante,
 * para que os quatro (inclusive o bucho) não se cruzem:
 *   esquerda → sobe pelo lado esquerdo   ·   direita → desce pelo lado direito
 *   cima (bucho) → vai para a direita    ·   baixo (bucho) → vai para a esquerda
 */
import type { Arm, Board, Tile } from '@domino/rules';

export interface Rect {
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Valor da metade esquerda (pedra deitada) ou de cima (pedra em pé). */
  v1: number;
  /** Valor da metade direita ou de baixo. */
  v2: number;
  key: string;
}

interface Turtle {
  x: number;
  y: number;
  dx: number;
  dy: number;
  tx: number;
  ty: number;
  axis: 'x' | 'y';
  lo: number;
  hi: number;
  /** Acabou de fazer a curva: uma carroça aqui fica alinhada, para não encostar na pedra da curva. */
  turned?: boolean;
}

export const ARMS: Arm[] = ['left', 'right', 'up', 'down'];
const INNER = 2.3;

function startTurtles(board: Board, hx: number, hy: number): Record<Arm, Turtle> {
  const d = board.openingIsDouble;
  return {
    left: { x: d ? -0.5 : -1, y: 0, dx: -1, dy: 0, tx: 0, ty: -1, axis: 'x', lo: -hx, hi: -INNER },
    right: { x: d ? 0.5 : 1, y: 0, dx: 1, dy: 0, tx: 0, ty: 1, axis: 'x', lo: INNER, hi: hx },
    up: { x: 0, y: -1, dx: 0, dy: -1, tx: 1, ty: 0, axis: 'y', lo: -hy, hi: -INNER },
    down: { x: 0, y: 1, dx: 0, dy: 1, tx: -1, ty: 0, axis: 'y', lo: INNER, hi: hy },
  };
}

function orient(horiz: boolean, sign: number, inner: number, outer: number): [number, number] {
  // A metade "inner" fica do lado de onde a fileira veio.
  void horiz;
  return sign > 0 ? [inner, outer] : [outer, inner];
}

function step(t: Turtle, inner: number, outer: number, key: string): Rect {
  const dbl = inner === outer && !t.turned;
  t.turned = false;
  const len = dbl ? 1 : 2;
  const sign = t.axis === 'x' ? t.dx : t.dy;
  const endAlong = (t.axis === 'x' ? t.x : t.y) + sign * len;
  const overflow = (sign < 0 && endAlong < t.lo) || (sign > 0 && endAlong > t.hi);

  if (!overflow) {
    const horiz = (t.dx !== 0) !== dbl;
    const cx = t.x + (t.dx * len) / 2;
    const cy = t.y + (t.dy * len) / 2;
    const [v1, v2] = dbl ? [inner, inner] : orient(horiz, sign, inner, outer);
    t.x += t.dx * len;
    t.y += t.dy * len;
    return { cx, cy, w: horiz ? 2 : 1, h: horiz ? 1 : 2, v1, v2, key };
  }

  // Curva: a pedra fica atravessada na ponta e a fileira volta no sentido contrário.
  const horiz = t.tx !== 0;
  const cx = t.x + t.dx * 0.5 + t.tx * 0.5;
  const cy = t.y + t.dy * 0.5 + t.ty * 0.5;
  const [v1, v2] = orient(horiz, horiz ? t.tx : t.ty, inner, outer);
  t.x = t.x + t.dx + t.tx * 2;
  t.y = t.y + t.dy + t.ty * 2;
  t.dx = -t.dx;
  t.dy = -t.dy;
  t.turned = true;
  return { cx, cy, w: horiz ? 2 : 1, h: horiz ? 1 : 2, v1, v2, key };
}

export interface Layout {
  rects: Rect[];
  /** Onde a próxima pedra entraria em cada braço (para desenhar as pontas). */
  turtles: Record<Arm, Turtle>;
}

export function layoutBoard(board: Board, hx: number, hy: number): Layout {
  const o = board.opening;
  const rects: Rect[] = [
    board.openingIsDouble
      ? { cx: 0, cy: 0, w: 1, h: 2, v1: o.a, v2: o.a, key: 'opening' }
      : { cx: 0, cy: 0, w: 2, h: 1, v1: o.a, v2: o.b, key: 'opening' },
  ];
  const turtles = startTurtles(board, hx, hy);
  for (const arm of ARMS) {
    board.arms[arm].forEach((p, i) => rects.push(step(turtles[arm], p.inner, p.outer, `${arm}-${i}`)));
  }
  return { rects, turtles };
}

/** Retângulo onde a pedra entraria se fosse jogada naquele braço. */
export function targetRect(layout: Layout, arm: Arm, end: number, t: Tile): Rect {
  const tu = { ...layout.turtles[arm] };
  const outer = t.a === end ? t.b : t.a;
  return step(tu, end, outer, `target-${arm}`);
}

export function openingRect(t: Tile): Rect {
  return t.a === t.b
    ? { cx: 0, cy: 0, w: 1, h: 2, v1: t.a, v2: t.a, key: 'target-opening' }
    : { cx: 0, cy: 0, w: 2, h: 1, v1: t.a, v2: t.b, key: 'target-opening' };
}

export function bounds(rects: Rect[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.cx - r.w / 2);
    x1 = Math.max(x1, r.cx + r.w / 2);
    y0 = Math.min(y0, r.cy - r.h / 2);
    y1 = Math.max(y1, r.cy + r.h / 2);
  }
  return { x0, y0, x1, y1 };
}
