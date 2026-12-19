import { describe, expect, it } from 'vitest';
import { tilesOnBoard } from '../src/board.js';
import { apply, createMatch } from '../src/engine.js';
import type { MatchState } from '../src/types.js';

/** Joga partidas inteiras só com "tempo esgotado" e confere invariantes a cada passo. */
function simulate(seed: number): { state: MatchState; steps: number } {
  let state = createMatch(seed).state;
  let steps = 0;
  while (state.status === 'playing' && steps < 5000) {
    const cmd = state.hand.phase === 'ended'
      ? { type: 'START_NEXT_HAND' as const }
      : { type: 'TIMEOUT' as const, seat: state.hand.turn };
    const r = apply(state, cmd);
    if (!r.ok) throw new Error(`semente ${seed}, passo ${steps}: ${r.error}`);
    state = r.state;
    steps++;
    const inHands = state.hand.hands.reduce((n, h) => n + h.length, 0);
    const onBoard = state.hand.board ? tilesOnBoard(state.hand.board) : 0;
    if (inHands + onBoard !== 28) throw new Error(`semente ${seed}: ${inHands + onBoard} pedras`);
    if (state.scores[0] < 0 || state.scores[1] < 0) throw new Error('placar negativo');
  }
  return { state, steps };
}

describe('simulação de partidas completas', () => {
  it('300 partidas sorteadas terminam sem erro, sem perder pedras e com vencedor acima de 200', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { state } = simulate(seed);
      expect(state.status).toBe('finished');
      expect(state.winner).not.toBeNull();
      expect(Math.max(...state.scores)).toBeGreaterThanOrEqual(200);
    }
  });
});
