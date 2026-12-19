import { describe, expect, it } from 'vitest';
import { apply, createMatch, createMatchWithHands } from '../src/engine.js';
import { playerView } from '../src/views.js';
import { ALL_SIXES, STANDARD, correctOptionIndex, hands, run, runAll, wrongOptionIndex, T } from './helpers.js';

describe('saída', () => {
  it('a primeira mão sai com a carroça de sena', () => {
    const { state } = createMatchWithHands(STANDARD);
    expect(state.hand.starter).toBe(0);
    expect(state.hand.requirement).toBe('double-six');
    const r = apply(state, { type: 'PLAY', seat: 0, tile: '5-5' });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toBe('opening-requirement');
  });

  it('partida sorteada distribui 7 pedras a cada um', () => {
    const { state } = createMatch(12345);
    expect(state.hand.hands.map((h) => h.length)).toEqual([7, 7, 7, 7]);
  });

  it('quem bateu sai com qualquer carroça; sem carroça, 20 pontos para a dupla adversária', () => {
    const noDoubles = hands(
      ['0-1', '0-2', '0-3', '0-4', '0-5', '0-6', '1-2'],
      ['1-1', '1-3', '1-4', '1-5', '1-6', '2-3', '2-4'],
      ['2-2', '2-5', '2-6', '3-3', '3-4', '3-5', '3-6'],
      ['4-4', '4-5', '4-6', '5-5', '5-6', '6-6', '0-0'],
    );
    const { state, events } = createMatchWithHands(noDoubles, { kind: 'winner', seat: 0 });
    expect(state.scores).toEqual([0, 20]);
    expect(state.hand.turn).toBe(1);
    expect(state.hand.requirement).toBe('any');
    expect(events.some((e) => e.type === 'OPENING_WITHOUT_DOUBLE')).toBe(true);
  });

  it('não é a vez: recusado', () => {
    const { state } = createMatchWithHands(STANDARD);
    const r = apply(state, { type: 'PLAY', seat: 1, tile: '5-6', arm: 'left' });
    expect(r.ok === false && r.error).toBe('not-your-turn');
  });
});

describe('contagem dos pontos da mesa (múltipla escolha)', () => {
  it('toda jogada abre 4 alternativas, inclusive "sem pontos"', () => {
    const { state } = run(createMatchWithHands(STANDARD).state, { type: 'PLAY', seat: 0, tile: '6-6' });
    const p = state.hand.pendingCount!;
    expect(p.truePoints).toBe(0);
    expect(p.options).toHaveLength(4);
    expect(p.options).toContain(0);
    expect(new Set(p.options).size).toBe(4);
  });

  it('acertou: recebe os pontos verdadeiros', () => {
    let { state } = run(createMatchWithHands(STANDARD).state, { type: 'PLAY', seat: 0, tile: '6-6' });
    state = run(state, { type: 'CHOOSE_COUNT', seat: 0, optionIndex: correctOptionIndex(state) }).state;
    expect(state.scores).toEqual([0, 0]);
    state = run(state, { type: 'PLAY', seat: 1, tile: '3-6', arm: 'right' }).state;
    expect(state.hand.pendingCount!.truePoints).toBe(15);
    state = run(state, { type: 'CHOOSE_COUNT', seat: 1, optionIndex: correctOptionIndex(state) }).state;
    expect(state.scores[1]).toBe(15);
  });

  it('errou: recebe os pontos verdadeiros e o valor clicado vai para a dupla adversária', () => {
    let { state } = runAll(createMatchWithHands(STANDARD).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PLAY', seat: 1, tile: '3-6', arm: 'right' },
    ]);
    const idx = wrongOptionIndex(state);
    const clicked = state.hand.pendingCount!.options[idx]!;
    const before0 = state.scores[0];
    state = run(state, { type: 'CHOOSE_COUNT', seat: 1, optionIndex: idx }).state;
    expect(state.scores[1]).toBe(15);
    expect(state.scores[0]).toBe(before0 + clicked);
  });

  it('não escolheu até a jogada do próximo: perde os pontos', () => {
    const { state, events } = runAll(createMatchWithHands(STANDARD).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PLAY', seat: 1, tile: '3-6', arm: 'right' },
      { type: 'PLAY', seat: 2, tile: '2-6', arm: 'left' },
    ]);
    expect(events.some((e) => e.type === 'COUNT_EXPIRED' && e.seat === 1 && e.lostPoints === 15)).toBe(true);
    expect(state.scores[1]).toBe(0);
  });

  it('o aparelho vê as alternativas mas não sabe qual é a correta', () => {
    const { state } = run(createMatchWithHands(STANDARD).state, { type: 'PLAY', seat: 0, tile: '6-6' });
    const v0 = playerView(state, 0);
    expect(v0.countOptions).toHaveLength(4);
    expect(JSON.stringify(v0)).not.toContain('truePoints');
    expect(playerView(state, 1).countOptions).toBeNull();
  });
});

describe('passe', () => {
  it('passar com pedra que encaixa perde a partida', () => {
    const { state, events } = runAll(createMatchWithHands(STANDARD).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PASS', seat: 1 },
    ]);
    expect(state.status).toBe('finished');
    expect(state.winner).toBe(0);
    expect(events.some((e) => e.type === 'ILLEGAL_PASS')).toBe(true);
  });

  it('passes que não viram galo dão 20 pontos à dupla adversária de quem passou', () => {
    const { state } = runAll(createMatchWithHands(ALL_SIXES).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PASS', seat: 1 },
      { type: 'PASS', seat: 2 },
      { type: 'PASS', seat: 3 }, // galo não cantado: +50 para a dupla 1
      { type: 'PLAY', seat: 0, tile: '5-6', arm: 'left' },
      { type: 'PLAY', seat: 1, tile: '0-5', arm: 'left' },
      { type: 'PASS', seat: 2 },
      { type: 'PASS', seat: 3 },
      { type: 'PLAY', seat: 0, tile: '4-6', arm: 'right' }, // quebra a sequência: passes pontuam
    ]);
    // dupla 1: 50 (galo não cantado) + 20 (passe do assento 2); dupla 0: 20 (passe do assento 3)
    expect(state.scores).toEqual([20, 70]);
  });
});

describe('galo', () => {
  it('cantou e deu galo: 50 pontos para quem cantou', () => {
    const { state } = runAll(createMatchWithHands(ALL_SIXES).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'CALL_GALO', seat: 0 },
      { type: 'PASS', seat: 1 },
      { type: 'PASS', seat: 2 },
      { type: 'PASS', seat: 3 },
    ]);
    expect(state.scores).toEqual([50, 0]);
    expect(state.hand.turn).toBe(0);
  });

  it('deu galo e não cantou: 50 pontos para a dupla adversária', () => {
    const { state } = runAll(createMatchWithHands(ALL_SIXES).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PASS', seat: 1 },
      { type: 'PASS', seat: 2 },
      { type: 'PASS', seat: 3 },
    ]);
    expect(state.scores).toEqual([0, 50]);
  });

  it('cantou e alguém jogou: 50 pontos para a dupla adversária', () => {
    const { state } = runAll(createMatchWithHands(STANDARD).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'CALL_GALO', seat: 0 },
      { type: 'PLAY', seat: 1, tile: '5-6', arm: 'left' },
    ]);
    expect(state.scores[1]).toBe(50);
  });

  it('o botão vale só até o próximo jogador informar que passou', () => {
    const { state, events } = runAll(createMatchWithHands(ALL_SIXES).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'PASS', seat: 1 },
      { type: 'CALL_GALO', seat: 0 },
    ]);
    expect(events.some((e) => e.type === 'GALO_FALSE_CALL')).toBe(true);
    expect(state.scores[1]).toBe(50);
  });

  it('apertar galo sem ter dado galo: 50 pontos para a dupla adversária', () => {
    const { state } = runAll(createMatchWithHands(STANDARD).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'CALL_GALO', seat: 2 },
    ]);
    expect(state.scores[1]).toBe(50);
  });
});

describe('batida e jogo fechado', () => {
  it('batida comum: garagem da dupla adversária, arredondada para baixo', () => {
    let { state } = run(createMatchWithHands(STANDARD).state, { type: 'PLAY', seat: 0, tile: '6-6' });
    state = structuredClone(state);
    state.hand.hands[1] = [T('3-6')];
    const r = run(state, { type: 'PLAY', seat: 1, tile: '3-6', arm: 'right' });
    // dupla 0 na mão: assento 0 = 5-5,0-1..0-5 (25) + assento 2 (42) = 67 -> 65
    const domino = r.events.find((e) => e.type === 'DOMINO');
    expect(domino).toMatchObject({ seat: 1, withDouble: false, garage: 65 });
    expect(r.state.scores[1]).toBe(65);
    expect(r.state.hand.phase).toBe('ended');
    expect(r.state.nextHand).toEqual({ kind: 'winner', seat: 1 });
  });

  it('batida de carroça soma 20 pontos', () => {
    let { state } = runAll(createMatchWithHands(STANDARD, { kind: 'winner', seat: 0 }).state, [
      { type: 'PLAY', seat: 0, tile: '5-5' },
      { type: 'PLAY', seat: 1, tile: '5-6', arm: 'right' },
    ]);
    state = structuredClone(state);
    state.hand.hands[0] = state.hand.hands[0]!.filter((t) => !(t.a === 6 && t.b === 6));
    state.hand.hands[2] = [T('6-6')];
    const r = run(state, { type: 'PLAY', seat: 2, tile: '6-6', arm: 'right' });
    const domino = r.events.find((e) => e.type === 'DOMINO');
    expect(domino).toMatchObject({ seat: 2, withDouble: true, doubleBonus: 20 });
  });

  it('jogo fechado: ganha a dupla com menor contagem, levando a garagem da outra', () => {
    const blocked = hands(['5-5', '0-1'], ['0-2', '1-2'], ['0-3', '1-3'], ['0-4', '4-4']);
    const { state, events } = run(createMatchWithHands(blocked, { kind: 'winner', seat: 0 }).state, {
      type: 'PLAY',
      seat: 0,
      tile: '5-5',
    });
    // dupla 0: 1 + 3 + 4 = 8; dupla 1: 2 + 3 + 4 + 8 = 17 -> 15 para a dupla 0
    expect(events.find((e) => e.type === 'BLOCKED')).toMatchObject({ sums: [8, 17], winner: 0, points: 15 });
    expect(state.scores[0]).toBe(15);
    expect(state.nextHand).toEqual({ kind: 'double-six' });
  });
});

describe('carroças', () => {
  const FOUR = hands(
    ['1-1', '1-2', '2-2', '2-3', '3-3', '3-4', '4-4'],
    ['5-6', '0-5'],
    ['0-6', '5-5'],
    ['6-6', '0-0'],
  );

  it('4 carroças anunciadas na primeira jogada e todas deitadas: 40 pontos', () => {
    const { state, events } = runAll(createMatchWithHands(FOUR, { kind: 'winner', seat: 0 }).state, [
      { type: 'PLAY', seat: 0, tile: '1-1', announceFourDoubles: true },
      { type: 'PASS', seat: 1 }, { type: 'PASS', seat: 2 }, { type: 'PASS', seat: 3 },
      { type: 'PLAY', seat: 0, tile: '1-2', arm: 'right' },
      { type: 'PASS', seat: 1 }, { type: 'PASS', seat: 2 }, { type: 'PASS', seat: 3 },
      { type: 'PLAY', seat: 0, tile: '2-2', arm: 'right' },
      { type: 'PASS', seat: 1 }, { type: 'PASS', seat: 2 }, { type: 'PASS', seat: 3 },
      { type: 'PLAY', seat: 0, tile: '2-3', arm: 'right' },
      { type: 'PASS', seat: 1 }, { type: 'PASS', seat: 2 }, { type: 'PASS', seat: 3 },
      { type: 'PLAY', seat: 0, tile: '3-3', arm: 'right' },
      { type: 'PASS', seat: 1 }, { type: 'PASS', seat: 2 }, { type: 'PASS', seat: 3 },
      { type: 'PLAY', seat: 0, tile: '3-4', arm: 'right' },
      { type: 'PASS', seat: 1 }, { type: 'PASS', seat: 2 }, { type: 'PASS', seat: 3 },
      { type: 'PLAY', seat: 0, tile: '4-4', arm: 'right' },
    ]);
    expect(events.some((e) => e.type === 'FOUR_DOUBLES_COMPLETED' && e.points === 40)).toBe(true);
    expect(state.hand.phase).toBe('ended');
  });

  it('o anúncio das 4 carroças só vale na primeira jogada', () => {
    const { state } = runAll(createMatchWithHands(FOUR, { kind: 'winner', seat: 0 }).state, [
      { type: 'PLAY', seat: 0, tile: '1-1' },
      { type: 'PASS', seat: 1 }, { type: 'PASS', seat: 2 }, { type: 'PASS', seat: 3 },
    ]);
    const r = apply(state, { type: 'PLAY', seat: 0, tile: '1-2', arm: 'right', announceFourDoubles: true });
    expect(r.ok === false && r.error).toBe('four-doubles-not-allowed');
  });

  const FIVE = hands(
    ['0-0', '1-1', '2-2', '3-3', '4-4', '0-1', '0-2'],
    ['5-5', '6-6', '0-3', '0-4', '0-5', '0-6', '1-2'],
    ['1-3', '1-4', '1-5', '1-6', '2-3', '2-4', '2-5'],
    ['2-6', '3-4', '3-5', '3-6', '4-5', '4-6', '5-6'],
  );

  it('5 carroças: escolher 50 pontos e seguir com a mesma mão', () => {
    const { state } = run(createMatchWithHands(FIVE, { kind: 'winner', seat: 0 }).state, {
      type: 'CHOOSE_FIVE_DOUBLES',
      seat: 0,
      choice: 'points',
    });
    expect(state.scores[0]).toBe(50);
    expect(state.hand.hands[0]).toHaveLength(7);
  });

  it('5 carroças: escolher reembaralhar distribui de novo sem pontos', () => {
    const { state, events } = run(createMatchWithHands(FIVE, { kind: 'winner', seat: 0 }).state, {
      type: 'CHOOSE_FIVE_DOUBLES',
      seat: 0,
      choice: 'reshuffle',
    });
    expect(events.filter((e) => e.type === 'HAND_DEALT')).toHaveLength(1);
    expect(events.some((e) => e.type === 'POINTS' && e.reason === '5 carroças')).toBe(false);
    expect(state.hand.number).toBe(1);
  });

  it('5 carroças: a opção some depois da primeira jogada', () => {
    const { state } = runAll(createMatchWithHands(FIVE, { kind: 'winner', seat: 0 }).state, [
      { type: 'PLAY', seat: 0, tile: '0-0' },
    ]);
    const s2 = structuredClone(state);
    s2.hand.turn = 0;
    const r = apply(s2, { type: 'CHOOSE_FIVE_DOUBLES', seat: 0, choice: 'points' });
    expect(r.ok).toBe(false);
  });
});

describe('tempo esgotado (12 s)', () => {
  it('joga automaticamente a primeira pedra compatível', () => {
    const { state, events } = runAll(createMatchWithHands(STANDARD).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'TIMEOUT', seat: 1 },
    ]);
    expect(events.find((e) => e.type === 'TILE_PLAYED' && e.auto)).toMatchObject({ seat: 1, tile: '3-6' });
    expect(state.hand.pendingCount!.seat).toBe(1);
  });

  it('sem pedra compatível, registra o passe sem punição', () => {
    const { state } = runAll(createMatchWithHands(ALL_SIXES).state, [
      { type: 'PLAY', seat: 0, tile: '6-6' },
      { type: 'TIMEOUT', seat: 1 },
    ]);
    expect(state.status).toBe('playing');
    expect(state.hand.turn).toBe(2);
  });
});

describe('fim da partida (200 pontos)', () => {
  it('termina ao fim da mão quando uma dupla tem 200 ou mais e mais pontos', () => {
    const blocked = hands(['5-5', '0-1'], ['0-2', '1-2'], ['0-3', '1-3'], ['0-4', '4-4']);
    let { state } = run(createMatchWithHands(blocked, { kind: 'winner', seat: 0 }).state, { type: 'PLAY', seat: 0, tile: '5-5' });
    state = structuredClone(state);
    state.scores = [205, 190];
    const r = run(state, { type: 'START_NEXT_HAND' });
    expect(r.state.status).toBe('finished');
    expect(r.state.winner).toBe(0);
  });

  it('empate com 200 ou mais: a partida continua', () => {
    const blocked = hands(['5-5', '0-1'], ['0-2', '1-2'], ['0-3', '1-3'], ['0-4', '4-4']);
    let { state } = run(createMatchWithHands(blocked, { kind: 'winner', seat: 0 }).state, { type: 'PLAY', seat: 0, tile: '5-5' });
    state = structuredClone(state);
    state.scores = [210, 210];
    const r = run(state, { type: 'START_NEXT_HAND' });
    expect(r.state.status).toBe('playing');
    expect(r.state.hand.number).toBe(2);
  });
});

describe('visão de cada jogador', () => {
  it('ninguém recebe as pedras dos outros', () => {
    const { state } = createMatchWithHands(STANDARD);
    const v = playerView(state, 1);
    expect(v.myTiles).toEqual(['1-1', '1-2', '1-3', '1-4', '3-6', '4-6', '5-6']);
    const json = JSON.stringify(v);
    expect(json).not.toContain('"hands"');
    expect(v.hand.tilesLeft).toEqual([7, 7, 7, 7]);
  });
});
