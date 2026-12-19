/**
 * Desenho das pedras de marfim (Canvas 2D): face com brilho, espessura, linha central
 * cavada, pino de latão e pontos em baixo relevo. Luz sempre vindo de cima à esquerda.
 * Cada pedra é desenhada uma vez por tamanho e guardada em cache.
 */

const PIPS: Record<number, [number, number][]> = {
  0: [],
  1: [[0.5, 0.5]],
  2: [[0.27, 0.27], [0.73, 0.73]],
  3: [[0.27, 0.27], [0.5, 0.5], [0.73, 0.73]],
  4: [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]],
  5: [[0.27, 0.27], [0.73, 0.27], [0.5, 0.5], [0.27, 0.73], [0.73, 0.73]],
  6: [[0.27, 0.24], [0.73, 0.24], [0.27, 0.5], [0.73, 0.5], [0.27, 0.76], [0.73, 0.76]],
};

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function pip(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  const g = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r);
  g.addColorStop(0, '#0b0806');
  g.addColorStop(0.8, '#1d1711');
  g.addColorStop(1, '#3d3226');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  // Parede de baixo à direita pega luz: dá a sensação de ponto cavado.
  ctx.strokeStyle = 'rgba(255,252,240,.75)';
  ctx.lineWidth = Math.max(0.8, r * 0.22);
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.95, -0.1 * Math.PI, 0.62 * Math.PI);
  ctx.stroke();
}

function half(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, value: number, transpose: boolean): void {
  const pad = s * 0.1;
  const inner = s - pad * 2;
  const r = s * 0.098;
  for (const [px, py] of PIPS[value] ?? []) {
    const [u, v] = transpose ? [py, px] : [px, py];
    pip(ctx, x + pad + u * inner, y + pad + v * inner, r);
  }
}

export interface TileArtOptions {
  shadow?: boolean;
  back?: boolean;
}

/**
 * Pinta uma pedra no contexto. (w, h) é o tamanho total; a espessura ocupa a faixa de baixo.
 * Pedra deitada quando w > h.
 */
export function paintTile(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v1: number, v2: number, opt: TileArtOptions = {}): void {
  const horiz = w > h;
  const short = Math.min(w, h);
  const depth = Math.max(1.5, short * 0.1);
  const fh = h - depth;
  const r = short * 0.14;

  if (opt.shadow) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.55)';
    ctx.shadowBlur = short * 0.28;
    ctx.shadowOffsetX = short * 0.05;
    ctx.shadowOffsetY = short * 0.12;
    ctx.fillStyle = '#000';
    rr(ctx, x + 1, y + depth, w - 2, fh, r);
    ctx.fill();
    ctx.restore();
  }

  // Espessura (lateral da pedra).
  const side = ctx.createLinearGradient(0, y + depth, 0, y + h);
  side.addColorStop(0, '#d8caa9');
  side.addColorStop(1, '#a89573');
  ctx.fillStyle = side;
  rr(ctx, x, y + depth, w, fh, r);
  ctx.fill();

  // Face.
  const face = ctx.createLinearGradient(x, y, x + w, y + fh);
  if (opt.back) {
    face.addColorStop(0, '#f2e9d6');
    face.addColorStop(1, '#ddd0b3');
  } else {
    face.addColorStop(0, '#fffbf2');
    face.addColorStop(0.55, '#f4ecdb');
    face.addColorStop(1, '#e6dac0');
  }
  ctx.fillStyle = face;
  rr(ctx, x, y, w, fh, r);
  ctx.fill();

  const sheen = ctx.createRadialGradient(x + w * 0.22, y + fh * 0.18, 0, x + w * 0.22, y + fh * 0.18, Math.max(w, fh) * 0.75);
  sheen.addColorStop(0, 'rgba(255,255,255,.55)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  rr(ctx, x, y, w, fh, r);
  ctx.fill();

  // Borda: luz em cima à esquerda, sombra embaixo à direita.
  const edge = ctx.createLinearGradient(x, y, x + w, y + fh);
  edge.addColorStop(0, 'rgba(255,255,255,.9)');
  edge.addColorStop(0.5, 'rgba(255,255,255,.15)');
  edge.addColorStop(1, 'rgba(110,90,60,.45)');
  ctx.strokeStyle = edge;
  ctx.lineWidth = Math.max(1, short * 0.035);
  rr(ctx, x + 0.5, y + 0.5, w - 1, fh - 1, r);
  ctx.stroke();

  if (opt.back) {
    ctx.fillStyle = 'rgba(120,95,60,.28)';
    ctx.font = `600 ${Math.round(short * 0.34)}px "Cormorant Garamond", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('L&G', x + w / 2, y + fh / 2);
    return;
  }

  // Linha central cavada e pino de latão.
  ctx.lineCap = 'round';
  const lw = Math.max(1, short * 0.035);
  ctx.lineWidth = lw;
  ctx.strokeStyle = 'rgba(70,52,32,.6)';
  ctx.beginPath();
  if (horiz) { ctx.moveTo(x + w / 2, y + fh * 0.14); ctx.lineTo(x + w / 2, y + fh * 0.86); }
  else { ctx.moveTo(x + w * 0.14, y + fh / 2); ctx.lineTo(x + w * 0.86, y + fh / 2); }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,.7)';
  ctx.beginPath();
  if (horiz) { ctx.moveTo(x + w / 2 + lw, y + fh * 0.16); ctx.lineTo(x + w / 2 + lw, y + fh * 0.84); }
  else { ctx.moveTo(x + w * 0.16, y + fh / 2 + lw); ctx.lineTo(x + w * 0.84, y + fh / 2 + lw); }
  ctx.stroke();

  const pr = short * 0.075;
  const pcx = x + w / 2, pcy = y + fh / 2;
  const brass = ctx.createRadialGradient(pcx - pr * 0.4, pcy - pr * 0.4, pr * 0.1, pcx, pcy, pr);
  brass.addColorStop(0, '#fbe7b5');
  brass.addColorStop(0.6, '#b8904a');
  brass.addColorStop(1, '#6e5124');
  ctx.fillStyle = brass;
  ctx.beginPath();
  ctx.arc(pcx, pcy, pr, 0, Math.PI * 2);
  ctx.fill();

  if (horiz) {
    const s = Math.min(w / 2, fh);
    half(ctx, x, y + (fh - s) / 2, s, v1, true);
    half(ctx, x + w / 2, y + (fh - s) / 2, s, v2, true);
  } else {
    const s = Math.min(w, fh / 2);
    half(ctx, x + (w - s) / 2, y, s, v1, false);
    half(ctx, x + (w - s) / 2, y + fh / 2, s, v2, false);
  }
}

const cache = new Map<string, HTMLCanvasElement>();

/** Pedra pronta em cache, com margem para a sombra. Retorna a imagem e a margem em pixels. */
export function tileImage(v1: number, v2: number, wPx: number, hPx: number, shadow = true): { img: HTMLCanvasElement; pad: number } {
  const w = Math.max(4, Math.round(wPx));
  const h = Math.max(4, Math.round(hPx));
  const pad = shadow ? Math.ceil(Math.min(w, h) * 0.45) : 0;
  const key = `${v1}|${v2}|${w}x${h}|${shadow ? 1 : 0}`;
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

export function woodGrain(): string {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3a2316';
  g.fillRect(0, 0, 512, 256);
  let s = 11;
  const r = (): number => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 180; i++) {
    const y = r() * 256, a = 0.05 + r() * 0.14;
    g.strokeStyle = r() > 0.5 ? `rgba(16,8,3,${a})` : `rgba(140,86,48,${a * 0.6})`;
    g.lineWidth = 0.6 + r() * 2.4;
    g.beginPath();
    for (let x = 0; x <= 512; x += 16) g.lineTo(x, y + Math.sin(x * 0.011 + i) * 5 + Math.sin(x * 0.047 + i * 2) * 1.4);
    g.stroke();
  }
  return c.toDataURL('image/jpeg', 0.82);
}
