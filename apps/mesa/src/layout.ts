/**
 * Posição das pedras na mesa, vista de cima (unidades: 1 = largura de uma pedra).
 *
 * Cada braço anda em linha reta e vira 90° na borda, como na mesa de referência.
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
  /** Até onde o braço pode ir em cada sentido (+x, −x, +y, −y). Encolhe a cada volta completa. */
  lim: { px: number; nx: number; py: number; ny: number };
  /** Quadrante do braço: nenhuma pedra dele sai daqui, para não invadir o caminho dos outros. */
  zone: { x0: number; x1: number; y0: number; y1: number };
  turns: number;
  /** Pedras seguidas em linha reta desde a última curva (evita a "escadinha"). */
  run: number;
}

export const ARMS: Arm[] = ['left', 'right', 'up', 'down'];
/** Folga em volta da linha central e da coluna do bucho. */
const INNER = 1.7;

/**
 * Como na mesa de referência: a fileira anda reto até a borda, vira 90° (sempre no sentido
 * horário) e segue pela lateral. Cada braço fica no seu quadrante:
 *   direita → desce pela borda direita · esquerda → sobe pela borda esquerda
 *   cima (bucho) → segue pelo alto para a direita · baixo (bucho) → segue por baixo para a esquerda
 */
function startTurtles(board: Board, hx: number, hy: number): Record<Arm, Turtle> {
  const d = board.openingIsDouble;
  const I = Infinity, c = d ? 0.48 : 0.98;
  return {
    left: { x: d ? -0.5 : -1, y: 0, dx: -1, dy: 0, turns: 0, run: 9, lim: { nx: -hx, ny: -hy, px: -INNER, py: -INNER }, zone: { x0: -I, x1: -c, y0: -I, y1: 1.02 } },
    right: { x: d ? 0.5 : 1, y: 0, dx: 1, dy: 0, turns: 0, run: 9, lim: { px: hx, py: hy, nx: INNER, ny: INNER }, zone: { x0: c, x1: I, y0: -1.02, y1: I } },
    up: { x: 0, y: -1, dx: 0, dy: -1, turns: 0, run: 9, lim: { ny: -hy, px: hx, py: -INNER, nx: INNER }, zone: { x0: -1.02, x1: I, y0: -I, y1: -0.98 } },
    down: { x: 0, y: 1, dx: 0, dy: 1, turns: 0, run: 9, lim: { py: hy, nx: -hx, ny: INNER, px: -INNER }, zone: { x0: -I, x1: 1.02, y0: 0.98, y1: I } },
  };
}

function limitFor(t: Turtle): number {
  if (t.dx > 0) return t.lim.px;
  if (t.dx < 0) return t.lim.nx;
  if (t.dy > 0) return t.lim.py;
  return t.lim.ny;
}

/** Valores das metades: a metade "inner" fica do lado de onde a fileira veio. */
function halves(sign: number, inner: number, outer: number): [number, number] {
  return sign > 0 ? [inner, outer] : [outer, inner];
}

/** Pedra seguindo reto. */
function straight(t: Turtle, inner: number, outer: number, key: string): { rect: Rect; next: Turtle } {
  const dbl = inner === outer;
  const len = dbl ? 1 : 2;
  const sign = t.dx !== 0 ? t.dx : t.dy;
  const horiz = (t.dx !== 0) !== dbl;
  const [v1, v2] = dbl ? [inner, inner] : halves(sign, inner, outer);
  return {
    rect: { cx: t.x + (t.dx * len) / 2, cy: t.y + (t.dy * len) / 2, w: horiz ? 2 : 1, h: horiz ? 1 : 2, v1, v2, key },
    next: { ...t, x: t.x + t.dx * len, y: t.y + t.dy * len, run: t.run + 1 },
  };
}

/** Curva de 90°: a pedra fica atravessada logo depois da ponta e a fileira segue no novo sentido. */
function turn(t: Turtle, inner: number, outer: number, key: string, cw: boolean): { rect: Rect; next: Turtle } {
  const tx = cw ? -t.dy : t.dy, ty = cw ? t.dx : -t.dx;
  const horiz = tx !== 0;
  const [v1, v2] = halves(horiz ? tx : ty, inner, outer);
  return {
    rect: { cx: t.x + t.dx * 0.5 + tx * 0.5, cy: t.y + t.dy * 0.5 + ty * 0.5, w: horiz ? 2 : 1, h: horiz ? 1 : 2, v1, v2, key },
    next: { ...t, x: t.x + t.dx * 0.5 + tx * 1.5, y: t.y + t.dy * 0.5 + ty * 1.5, dx: tx, dy: ty, turns: t.turns + 1, run: 0 },
  };
}

function inZone(r: Rect, z: Turtle['zone']): boolean {
  return r.cx - r.w / 2 >= z.x0 && r.cx + r.w / 2 <= z.x1 && r.cy - r.h / 2 >= z.y0 && r.cy + r.h / 2 <= z.y1;
}

/**
 * Duas pedras paralelas encostadas pelo lado comprido (um "U" fechado) ficam erradas na mesa:
 * cada pedra só pode encostar na anterior pela ponta.
 */
export function sideBySide(a: Rect, b: Rect): boolean {
  const ah = a.w > a.h, bh = b.w > b.h;
  if (ah !== bh || a.w === a.h) return false;
  if (ah) {
    const ov = Math.min(a.cx + a.w / 2, b.cx + b.w / 2) - Math.max(a.cx - a.w / 2, b.cx - b.w / 2);
    return ov > 0.4 && Math.abs(Math.abs(a.cy - b.cy) - (a.h + b.h) / 2) < 0.2;
  }
  const ov = Math.min(a.cy + a.h / 2, b.cy + b.h / 2) - Math.max(a.cy - a.h / 2, b.cy - b.h / 2);
  return ov > 0.4 && Math.abs(Math.abs(a.cx - b.cx) - (a.w + b.w) / 2) < 0.2;
}

function clash(r: Rect, others: Rect[], prev: Rect | undefined, zone?: Turtle['zone'], arm?: Arm): boolean {
  if (zone && !inZone(r, zone)) return true;
  if (prev && sideBySide(r, prev)) return true;
  const m = 0.12;
  for (const o of others) {
    if (o === prev || (arm && o.key === `reserved-${arm}`)) continue;
    if (Math.abs(r.cx - o.cx) < (r.w + o.w) / 2 + m && Math.abs(r.cy - o.cy) < (r.h + o.h) / 2 + m) return true;
  }
  return false;
}

/** Existe caminho livre por mais `depth` pedras a partir daqui? (evita a fileira entrar num beco) */
function viable(t: Turtle, depth: number, all: Rect[], prev: Rect, arm: Arm): boolean {
  if (depth === 0) return true;
  for (const o of [straight(t, 1, 2, ''), turn(t, 1, 2, '', true), turn(t, 1, 2, '', false)]) {
    if (!clash(o.rect, all, prev, t.zone, arm) && viable(o.next, depth - 1, [...all, o.rect], o.rect, arm)) return true;
  }
  return false;
}

/**
 * Escolhe onde a próxima pedra do braço entra: reto enquanto couber na borda; na borda,
 * vira 90° no sentido horário. Nunca encosta numa pedra que não seja a anterior, e evita
 * caminhos sem saída olhando cinco pedras à frente. Se for preciso, sai da borda e a mesa
 * diminui o zoom.
 */
function step(t: Turtle, inner: number, outer: number, key: string, prev: Rect, all: Rect[], arm: Arm): Rect {
  const s = straight(t, inner, outer, key);
  const sign = t.dx !== 0 ? t.dx : t.dy;
  const end = t.dx !== 0 ? s.next.x : s.next.y;
  const lim = limitFor(t);
  const inside = sign > 0 ? end <= lim : end >= lim;
  const cw = turn(t, inner, outer, key, true);
  const ccw = turn(t, inner, outer, key, false);
  // Para fora = afastando do centro da mesa. Depois da 2ª curva a fileira só vira para fora,
  // senão ela se fecha num caracol e fica sem saída; a mesa diminui o zoom para caber.
  const out = (o: { next: Turtle }): boolean => o.next.dx * t.x + o.next.dy * t.y > 0;
  const okTurn = (o: { next: Turtle }, isCw: boolean): boolean => (t.turns < 2 ? isCw || out(o) : out(o));
  // Logo depois de uma curva, segue reto (se couber); fora da borda, prefere seguir para fora
  // a virar de novo, para a fileira não fazer "escadinha".
  const options = (t.run === 0
    ? [s, cw, ccw].filter((o) => o === s || okTurn(o, o === cw))
    : inside
      ? [s, cw, ccw].filter((o) => o === s || okTurn(o, o === cw))
      : t.turns < 2
        ? [cw, ccw, s].filter((o) => (o === s ? out(s) : okTurn(o, o === cw)))
        : [s, cw, ccw].filter((o) => (o === s ? out(s) : okTurn(o, o === cw)))
  );
  if (!options.length) options.push(s, cw, ccw);
  // Carroça nunca faz a curva: fica sempre atravessada e centralizada na fileira, mesmo na
  // ponta (é curta, cabe); quem vira é a pedra seguinte.
  if (inner === outer && !clash(s.rect, all, prev, undefined, arm)) {
    Object.assign(t, s.next);
    all.push(s.rect);
    return s.rect;
  }
  const free = options.filter((o) => !clash(o.rect, all, prev, t.zone, arm));
  const loose = free.length ? free : options.filter((o) => !clash(o.rect, all, prev, undefined, arm));
  const pick = loose.find((o) => viable(o.next, 5, [...all, o.rect], o.rect, arm)) ?? loose[0] ?? s;
  Object.assign(t, pick.next);
  all.push(pick.rect);
  return pick.rect;
}

export interface Layout {
  rects: Rect[];
  /** Onde a próxima pedra entraria em cada braço (para desenhar as pontas). */
  turtles: Record<Arm, Turtle>;
  /** Última pedra de cada braço (a que a próxima vai encostar). */
  last: Record<Arm, Rect>;
  /** Todas as pedras já postas, para conferir encostos. */
  all: Rect[];
}

function layoutOnce(board: Board, hx: number, hy: number): Layout {
  const o = board.opening;
  const rects: Rect[] = [
    board.openingIsDouble
      ? { cx: 0, cy: 0, w: 1, h: 2, v1: o.a, v2: o.a, key: 'opening' }
      : { cx: 0, cy: 0, w: 2, h: 1, v1: o.a, v2: o.b, key: 'opening' },
  ];
  const turtles = startTurtles(board, hx, hy);
  const all: Rect[] = [rects[0]!];
  if (board.openingIsDouble) {
    // Reserva o começo das colunas do bucho, para os braços laterais não ocuparem a saída delas.
    all.push({ cx: 0, cy: -3.05, w: 2.1, h: 4.1, v1: 0, v2: 0, key: 'reserved-up' });
    all.push({ cx: 0, cy: 3.05, w: 2.1, h: 4.1, v1: 0, v2: 0, key: 'reserved-down' });
  }
  const last: Record<Arm, Rect> = { left: rects[0]!, right: rects[0]!, up: rects[0]!, down: rects[0]! };
  for (const arm of ARMS) {
    board.arms[arm].forEach((p, i) => {
      const r = step(turtles[arm], p.inner, p.outer, `${arm}-${i}`, last[arm], all, arm);
      last[arm] = r;
      rects.push(r);
    });
  }
  return { rects, turtles, last, all };
}

function overlaps(rects: Rect[]): boolean {
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i]!, b = rects[j]!;
    const w = Math.min(a.cx + a.w / 2, b.cx + b.w / 2) - Math.max(a.cx - a.w / 2, b.cx - b.w / 2);
    const h = Math.min(a.cy + a.h / 2, b.cy + b.h / 2) - Math.max(a.cy - a.h / 2, b.cy - b.h / 2);
    if (w > 0.01 && h > 0.01) return true;
  }
  return false;
}

/**
 * Posição de todas as pedras. Se, na área da mesa, alguma fileira esbarraria em outra
 * (mesas baixas, mãos longas), reorganiza com mais espaço: a mesa só diminui o zoom.
 */
export function layoutBoard(board: Board, hx: number, hy: number): Layout {
  let lay = layoutOnce(board, hx, hy);
  for (let k = 1; k <= 6 && overlaps(lay.rects); k++) lay = layoutOnce(board, hx * (1 + 0.15 * k), hy * (1 + 0.15 * k));
  return lay;
}

/** Retângulo onde a pedra entraria se fosse jogada naquele braço. */
export function targetRect(layout: Layout, arm: Arm, end: number, t: Tile): Rect {
  const tu = { ...layout.turtles[arm] };
  const outer = t.a === end ? t.b : t.a;
  return step(tu, end, outer, `target-${arm}`, layout.last[arm], [...layout.all], arm);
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
