/**
 * Aparência escolhida por cada jogador (só neste aparelho): mesa e pedras.
 * Não muda nada no jogo nem nos outros aparelhos.
 */
import { setTileTheme, TILE_THEMES, woodGrain } from './tile-art';

export interface TableTheme {
  id: string;
  name: string;
  /** Feltro: centro, meio e borda do degradê. */
  felt: [string, string, string];
  /** Madeira da moldura: base e veios claros. */
  wood: [string, string];
  /** Tampo de madeira no lugar do feltro (base e veios). */
  top?: [string, string];
}

export const TABLE_THEMES: TableTheme[] = [
  { id: 'verde', name: 'Feltro verde', felt: ['#1d6149', '#12452f', '#0a2c1f'], wood: ['#3a2316', 'rgba(140,86,48,A)'] },
  { id: 'azul', name: 'Azul royal', felt: ['#2a5f96', '#183f6a', '#0a2142'], wood: ['#1b1411', 'rgba(110,90,80,A)'] },
  { id: 'vinho', name: 'Vinho', felt: ['#80283c', '#5b1828', '#330a15'], wood: ['#4a1c12', 'rgba(170,84,52,A)'] },
  { id: 'grafite', name: 'Grafite e cobre', felt: ['#4b5157', '#33383d', '#1a1c1f'], wood: ['#6a3a22', 'rgba(220,140,90,A)'] },
  { id: 'carvalho', name: 'Tampo de carvalho', felt: ['#7d5530', '#5f3f22', '#3a2512'], wood: ['#24150c', 'rgba(120,80,50,A)'], top: ['#8a6136', 'rgba(60,34,14,A)'] },
];

const K_TABLE = 'lg-domino-mesa';
const K_TILE = 'lg-domino-pedra';
const woodCache = new Map<string, string>();

function wood(base: string, light: string): string {
  const k = base + light;
  let u = woodCache.get(k);
  if (!u) { u = `url(${woodGrain(base, light)})`; woodCache.set(k, u); }
  return u;
}

export function tableThemeId(): string {
  try { return localStorage.getItem(K_TABLE) ?? 'verde'; } catch { return 'verde'; }
}
export function tileThemeSaved(): string {
  try { return localStorage.getItem(K_TILE) ?? 'marfim'; } catch { return 'marfim'; }
}

export function applyTable(id: string): void {
  const t = TABLE_THEMES.find((x) => x.id === id) ?? TABLE_THEMES[0]!;
  const r = document.documentElement.style;
  r.setProperty('--wood', wood(t.wood[0], t.wood[1]));
  r.setProperty('--felt-bg', t.top
    ? `linear-gradient(rgba(0,0,0,.08), rgba(0,0,0,.28)), ${wood(t.top[0], t.top[1])} center/cover`
    : `radial-gradient(110% 85% at 50% 45%, ${t.felt[0]} 0%, ${t.felt[1]} 55%, ${t.felt[2]} 100%)`);
  document.body.dataset.mesa = t.id;
  try { localStorage.setItem(K_TABLE, t.id); } catch { /* sem armazenamento */ }
}

export function applyTiles(id: string): void {
  setTileTheme(id);
  try { localStorage.setItem(K_TILE, id); } catch { /* sem armazenamento */ }
}

/** Amostra de cor para o seletor. */
export function tableSwatch(t: TableTheme): string {
  const felt = t.top
    ? `linear-gradient(90deg, ${t.top[0]}, ${t.felt[1]})`
    : `radial-gradient(circle at 50% 45%, ${t.felt[0]}, ${t.felt[2]})`;
  return `background:${felt}; box-shadow: inset 0 0 0 5px ${t.wood[0]}, inset 0 0 0 6px rgba(210,174,108,.5);`;
}

export { TILE_THEMES };
