/**
 * Desenho das pedras, plano (vista de cima), no estilo das referências do usuário:
 * marfim liso, borda bege fina, bolinhas pretas com folga até a borda, linha central fina
 * e um pino dourado pequeno. Só uma sombra discreta na mesa. Cada pedra é desenhada uma
 * vez por tamanho.
 */

/** Posição das bolinhas dentro de meia pedra (quadrado 0..1). */
const PIPS: Record<number, [number, number][]> = {
  0: [],
  1: [[0.5, 0.5]],
  2: [[0.2, 0.2], [0.8, 0.8]],
  3: [[0.2, 0.2], [0.5, 0.5], [0.8, 0.8]],
  4: [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]],
  5: [[0.2, 0.2], [0.8, 0.2], [0.5, 0.5], [0.2, 0.8], [0.8, 0.8]],
  6: [[0.2, 0.14], [0.8, 0.14], [0.2, 0.5], [0.8, 0.5], [0.2, 0.86], [0.8, 0.86]],
};

/** Estilos de pedra que cada jogador pode escolher (só muda o visual neste aparelho). */
export interface TileTheme {
  id: string;
  name: string;
  face: string;
  /** Segunda cor da face (degradê suave), opcional. */
  face2?: string;
  edge: string;
  line: string;
  /** Cor das bolinhas: uma só, ou uma por número (1 a 6). */
  pip: string | string[];
  pin: [string, string];
}

export const TILE_THEMES: TileTheme[] = [
  { id: 'marfim', name: 'Marfim', face: '#f4eedf', edge: '#d3c4a3', line: '#bcae8d', pip: '#1c1a18', pin: ['#f6dc97', '#a8812f'] },
  { id: 'ebano', name: 'Ébano', face: '#26232a', face2: '#17151a', edge: '#4c4652', line: '#5e5866', pip: '#f3ecdc', pin: ['#f6dc97', '#a8812f'] },
  { id: 'colorida', name: 'Colorida', face: '#fbfaf5', edge: '#d9d3c3', line: '#c9c1ae', pip: ['#1c1a18', '#1c64c8', '#2b9348', '#d62828', '#7b2cbf', '#e85d04', '#1d3557'], pin: ['#e9eef5', '#8a96a8'] },
  { id: 'jade', name: 'Jade', face: '#cfe9d9', face2: '#9ccbb0', edge: '#6f9f86', line: '#7fae94', pip: '#0e3b2b', pin: ['#f6dc97', '#a8812f'] },
  { id: 'ambar', name: 'Âmbar', face: '#f6cf7c', face2: '#dc9b3c', edge: '#a8722a', line: '#b98436', pip: '#5a1408', pin: ['#fff2d6', '#b9956a'] },
];

let theme: TileTheme = TILE_THEMES[0]!;
export function setTileTheme(id: string): void {
  theme = TILE_THEMES.find((t) => t.id === id) ?? TILE_THEMES[0]!;
  cache.clear();
}
export function tileThemeId(): string { return theme.id; }

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function half(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, value: number, transpose: boolean): void {
  // Como na referência: bolinhas menores e com folga até a borda e até a linha do meio.
  const pad = s * 0.2;
  const inner = s - pad * 2;
  const r = s * 0.085;
  ctx.fillStyle = typeof theme.pip === 'string' ? theme.pip : theme.pip[value] ?? '#1c1a18';
  for (const [px, py] of PIPS[value] ?? []) {
    const [u, v] = transpose ? [py, px] : [px, py];
    ctx.beginPath();
    ctx.arc(x + pad + u * inner, y + pad + v * inner, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

export interface TileArtOptions {
  /** Sombra discreta embaixo da pedra (mesa). */
  shadow?: boolean;
  back?: boolean;
}

/** Pinta uma pedra plana no contexto. Pedra deitada quando w > h. */
export function paintTile(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v1: number, v2: number, opt: TileArtOptions = {}): void {
  const horiz = w > h;
  const short = Math.min(w, h);
  const bw = Math.max(1, short * 0.03);
  const r = short * 0.14;

  // Sombra discreta embaixo, como na referência (só na mesa).
  if (opt.shadow) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.38)';
    ctx.shadowBlur = short * 0.12;
    ctx.shadowOffsetY = short * 0.05;
    ctx.fillStyle = theme.face;
    rr(ctx, x + bw / 2, y + bw / 2, w - bw, h - bw, r);
    ctx.fill();
    ctx.restore();
  }

  // Face e borda.
  if (theme.face2) {
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, theme.face);
    g.addColorStop(1, theme.face2);
    ctx.fillStyle = g;
  } else ctx.fillStyle = theme.face;
  rr(ctx, x + bw / 2, y + bw / 2, w - bw, h - bw, r);
  ctx.fill();
  ctx.strokeStyle = theme.edge;
  ctx.lineWidth = bw;
  ctx.stroke();
  if (opt.back) return;

  // Linha central fina.
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = Math.max(1, short * 0.022);
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (horiz) { ctx.moveTo(x + w / 2, y + h * 0.16); ctx.lineTo(x + w / 2, y + h * 0.84); }
  else { ctx.moveTo(x + w * 0.16, y + h / 2); ctx.lineTo(x + w * 0.84, y + h / 2); }
  ctx.stroke();

  // Pontos.
  if (horiz) {
    const s = Math.min(w / 2, h);
    half(ctx, x, y + (h - s) / 2, s, v1, true);
    half(ctx, x + w / 2, y + (h - s) / 2, s, v2, true);
  } else {
    const s = Math.min(w, h / 2);
    half(ctx, x + (w - s) / 2, y, s, v1, false);
    half(ctx, x + (w - s) / 2, y + h / 2, s, v2, false);
  }

  // Pino dourado pequeno.
  const pr = short * 0.055;
  const cx = x + w / 2, cy = y + h / 2;
  const g = ctx.createRadialGradient(cx - pr * 0.35, cy - pr * 0.35, pr * 0.1, cx, cy, pr);
  g.addColorStop(0, theme.pin[0]);
  g.addColorStop(1, theme.pin[1]);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, pr, 0, Math.PI * 2);
  ctx.fill();
}

/** Verso da pedra (virada para baixo), para a mexida no começo da mão. */
export function paintBack(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const short = Math.min(w, h);
  const r = short * 0.14;
  ctx.fillStyle = '#2a231c';
  rr(ctx, x, y, w, h, r);
  ctx.fill();
  ctx.strokeStyle = 'rgba(226,184,102,.55)';
  ctx.lineWidth = Math.max(1, short * 0.04);
  rr(ctx, x + short * 0.1, y + short * 0.1, w - short * 0.2, h - short * 0.2, r * 0.6);
  ctx.stroke();
  ctx.fillStyle = 'rgba(226,184,102,.75)';
  ctx.beginPath();
  ctx.arc(x + w / 2, y + h / 2, short * 0.09, 0, Math.PI * 2);
  ctx.fill();
}

const cache = new Map<string, HTMLCanvasElement>();

/** Pedra pronta em cache, com margem para a sombra discreta. */
export function tileImage(v1: number, v2: number, wPx: number, hPx: number, shadow = true): { img: HTMLCanvasElement; pad: number } {
  const w = Math.max(4, Math.round(wPx));
  const h = Math.max(4, Math.round(hPx));
  const pad = shadow ? Math.ceil(Math.min(w, h) * 0.22) : 0;
  const key = `${theme.id}|${v1}|${v2}|${w}x${h}|${pad}`;
  let img = cache.get(key);
  if (!img) {
    if (cache.size > 400) cache.clear();
    img = document.createElement('canvas');
    img.width = w + pad * 2;
    img.height = h + pad * 2;
    paintTile(img.getContext('2d')!, pad, pad, w, h, v1, v2, { shadow });
    cache.set(key, img);
  }
  return { img, pad };
}

/** Textura de feltro (ruído fino) e de madeira, geradas no aparelho. */
export function feltNoise(): string {
  const c = document.createElement('canvas');
  c.width = c.height = 160;
  const g = c.getContext('2d')!;
  const d = g.createImageData(160, 160);
  let s = 7;
  for (let i = 0; i < d.data.length; i += 4) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const n = (s / 4294967296) * 255;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = n;
    d.data[i + 3] = 22;
  }
  g.putImageData(d, 0, 0);
  return c.toDataURL();
}

export function woodGrain(base = '#3a2316', light = 'rgba(140,86,48,A)'): string {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, 512, 256);
  let s = 11;
  const r = (): number => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 180; i++) {
    const y = r() * 256, a = 0.05 + r() * 0.14;
    g.strokeStyle = r() > 0.5 ? `rgba(16,8,3,${a})` : light.replace('A', String(a * 0.6));
    g.lineWidth = 0.6 + r() * 2.4;
    g.beginPath();
    for (let x = 0; x <= 512; x += 16) g.lineTo(x, y + Math.sin(x * 0.011 + i) * 5 + Math.sin(x * 0.047 + i * 2) * 1.4);
    g.stroke();
  }
  return c.toDataURL('image/jpeg', 0.82);
}
