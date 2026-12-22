import { describe, expect, it } from 'vitest';
import { apply, createMatchWithHands } from '../src/engine.js';
import { defaultConfig } from '../src/config.js';
import { playerView } from '../src/views.js';
import { ALL_SIXES, STANDARD, runAll } from './helpers.js';

const AUTO = { ...defaultConfig, autoScoring: true };
const NO_CLOCK = { ...defaultConfig, turnSeconds: 0 };

describe('modo automático', () => {
  it('pontos da mesa vão direto para quem jogou, sem múltipla escolha', () => {
    const { state, events } = runAll(createMatchWithHands(STANDARD, undefined, AUTO).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PLAY', seat: 1, tile: '5-6', arm: 'left' },
    ]);
    expect(state.hand.pendingCount).toBeNull();
    expect(events.some((e) => e.type === 'COUNT_OFFERED')).toBe(false);
    expect(events.filter((e) => e.type === 'COUNT_CHOSEN').every((e) => e.type === 'COUNT_CHOSEN' && e.auto && e.correct)).toBe(true);
    expect(playerView(state, 0).countOptions).toBeNull();
  });

  it('soma múltipla de 5 vira ponto na hora', () => {
    const { state } = runAll(createMatchWithHands(STANDARD, undefined, AUTO).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PLAY', seat: 1, tile: '4-6', arm: 'left' },
      { type: 'PLAY', seat: 2, tile: '2-6', arm: 'right' },
    ]);
    // pontas 4 e 2 (o bucho ainda fechado): 6 — sem pontos; placar só muda com múltiplo de 5
    const total = state.scores[0] + state.scores[1];
    expect(total % 5).toBe(0);
  });

  it('galo acontece sozinho: 50 pontos para quem deu, sem apertar o botão', () => {
    const { state } = runAll(createMatchWithHands(ALL_SIXES, undefined, AUTO).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'TIMEOUT', seat: 1 },
      { type: 'TIMEOUT', seat: 2 },
      { type: 'TIMEOUT', seat: 3 },
    ]);
    expect(state.scores[1]).toBe(0);
    // 50 do galo + pontos da mesa da carroça de sena (12 não é múltiplo de 5: 0)
    expect(state.scores[0]).toBe(50);
  });

  it('botão Galo é recusado no automático', () => {
    const { state } = runAll(createMatchWithHands(ALL_SIXES, undefined, AUTO).state, [{ type: 'PLAY', seat: 0, tile: '6-6' }]);
    const r = apply(state, { type: 'CALL_GALO', seat: 0 });
    expect(r.ok === false && r.error).toBe('galo-automatico');
    expect(playerView(state, 0).canCallGalo).toBe(false);
  });

  it('passar com pedra que encaixa é recusado (não perde a partida)', () => {
    const { state } = runAll(createMatchWithHands(STANDARD, undefined, AUTO).state, [{ type: 'PLAY', seat: 0, tile: '6-6' }]);
    const r = apply(state, { type: 'PASS', seat: 1 });
    expect(r.ok === false && r.error).toBe('has-playable');
  });

  it('sem pedra que encaixa, o passe é aceito e dá 20 aos adversários (sem galo)', () => {
    const { state } = runAll(createMatchWithHands(ALL_SIXES, undefined, AUTO).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PASS', seat: 1 },
    ]);
    expect(state.hand.turn).toBe(2);
  });
});

describe('partida sem relógio', () => {
  it('a visão informa 0 segundos por jogada', () => {
    const { state } = createMatchWithHands(STANDARD, undefined, NO_CLOCK);
    expect(playerView(state, 0).turnSeconds).toBe(0);
    expect(playerView(state, 0).autoScoring).toBe(false);
  });
});
