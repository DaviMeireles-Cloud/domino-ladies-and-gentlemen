// Joga mãos aleatórias com o motor real e confere se alguma pedra da mesa fica sobreposta a outra.
import { apply, createMatch, legalPlays, tileId } from '@domino/rules';
import type { MatchState } from '@domino/rules';
import { layoutBoard, sideBySide, type Rect } from '../src/layout';

const HX = Number(process.argv[2] ?? 6.9);
const HY = Number(process.argv[3] ?? 7.5);
const N = Number(process.argv[4] ?? 2000);

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.cx + a.w / 2, b.cx + b.w / 2) - Math.max(a.cx - a.w / 2, b.cx - b.w / 2);
  const h = Math.min(a.cy + a.h / 2, b.cy + b.h / 2) - Math.max(a.cy - a.h / 2, b.cy - b.h / 2);
  return w > 0 && h > 0 ? w * h : 0;
}

let seed = 1, worst = 0, bad = 0, maxTiles = 0, uturns = 0, stairs = 0, offDoubles = 0;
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
    // Carroça sempre atravessada e centralizada na linha da pedra em que encosta (pedido do usuário).
    for (const arm of ['left', 'right', 'up', 'down']) {
      const rs = rects.filter((r) => r.key.startsWith(arm + '-'));
      for (let i = 1; i < rs.length; i++) {
        const d = rs[i]!, prev = rs[i - 1]!;
        if (d.v1 !== d.v2) continue;
        const hp = prev.w > prev.h;
        if (!(hp ? Math.abs(d.cy - prev.cy) < 0.01 && d.h > d.w : Math.abs(d.cx - prev.cx) < 0.01 && d.w > d.h)) offDoubles++;
      }
    }
    // "Escadinha": duas curvas seguidas no mesmo braço (pedras comuns mudando de direção duas vezes seguidas).
    for (const arm of ['left', 'right', 'up', 'down']) {
      const rs = rects.filter((r) => r.key.startsWith(arm + '-') && r.v1 !== r.v2);
      const o = rs.map((r) => (r.w > r.h ? 'h' : 'v'));
      for (let i = 2; i < o.length; i++) if (o[i] !== o[i - 1] && o[i - 1] !== o[i - 2] && Number(rs[i]!.key.split('-')[1]) - Number(rs[i - 2]!.key.split('-')[1]) === 2) stairs++;
    }
    maxTiles = Math.max(maxTiles, rects.length);
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      // Pedra seguinte do mesmo braço encostada pelo lado comprido (o caso da imagem do usuário).
      const [ai] = rects[i]!.key.split('-'), [aj] = rects[j]!.key.split('-');
      const ni = Number(rects[i]!.key.split('-')[1]), nj = Number(rects[j]!.key.split('-')[1]);
      if (ai === aj && Math.abs(ni - nj) === 1 && sideBySide(rects[i]!, rects[j]!)) uturns++;
      const o = overlap(rects[i]!, rects[j]!);
      if (o > 0.01) {
        bad++;
        worst = Math.max(worst, o);
        if (examples.length < 6) examples.push(`${rects[i]!.key} × ${rects[j]!.key} (área ${o.toFixed(2)})`);
      }
    }
  }
}
console.log(`mãos: ${N} · maior mesa: ${maxTiles} pedras · sobreposições: ${bad} · pior área: ${worst.toFixed(2)} · pedras lado a lado: ${uturns} · escadinhas: ${stairs} · carroças fora do centro: ${offDoubles}`);
for (const e of examples) console.log('  ', e);
if (bad > 0 || uturns > 0 || offDoubles > 0) { console.error('FALHOU: pedras sobrepostas ou lado a lado'); process.exit(1); }
