// Joga mãos aleatórias com o motor real e confere se alguma pedra da mesa fica sobreposta a outra.
import { apply, createMatch, legalPlays, tileId } from '@domino/rules';
import type { MatchState } from '@domino/rules';
import { layoutBoard, type Rect } from '../src/layout';

const HX = Number(process.argv[2] ?? 6.9);
const HY = Number(process.argv[3] ?? 7.5);
const N = Number(process.argv[4] ?? 2000);

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.cx + a.w / 2, b.cx + b.w / 2) - Math.max(a.cx - a.w / 2, b.cx - b.w / 2);
  const h = Math.min(a.cy + a.h / 2, b.cy + b.h / 2) - Math.max(a.cy - a.h / 2, b.cy - b.h / 2);
  return w > 0 && h > 0 ? w * h : 0;
}

let seed = 1, worst = 0, bad = 0, maxTiles = 0;
const examples: string[] = [];
for (let g = 0; g < N; g++) {
  let s: MatchState = createMatch(seed++).state;
  let r = Math.imul(seed, 2654435761) >>> 0;
  const rnd = (): number => ((r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let k = 0; k < 200 && s.hand.phase === 'playing' && s.status === 'playing'; k++) {
    const seat = s.hand.turn;
    const plays = legalPlays(s, seat);
    const p = plays[Math.floor(rnd() * plays.length)];
    const res = p
      ? apply(s, { type: 'PLAY', seat, tile: tileId(p.tile), arm: p.arm === 'opening' ? undefined : p.arm })
      : apply(s, { type: 'PASS', seat });
    if (!res.ok) break;
    s = res.state;
    const b = s.hand.board;
    if (!b) continue;
    const { rects } = layoutBoard(b, HX, HY);
    maxTiles = Math.max(maxTiles, rects.length);
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const o = overlap(rects[i]!, rects[j]!);
      if (o > 0.01) {
        bad++;
        worst = Math.max(worst, o);
        if (examples.length < 6) examples.push(`${rects[i]!.key} × ${rects[j]!.key} (área ${o.toFixed(2)})`);
      }
    }
  }
}
console.log(`mãos: ${N} · maior mesa: ${maxTiles} pedras · sobreposições: ${bad} · pior área: ${worst.toFixed(2)}`);
for (const e of examples) console.log('  ', e);
