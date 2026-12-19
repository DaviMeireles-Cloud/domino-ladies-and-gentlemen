import { describe, expect, it } from 'vitest';
import { endsSum, openArms, openBoard, place, tablePoints } from '../src/board.js';
import { floor5, fullSet } from '../src/tiles.js';
import { T } from './helpers.js';

describe('pedras', () => {
  it('o jogo tem 28 pedras diferentes', () => {
    const set = fullSet();
    expect(set).toHaveLength(28);
    expect(new Set(set.map((t) => `${t.a}-${t.b}`)).size).toBe(28);
  });

  it('garagem arredonda para baixo ao múltiplo de 5 (24 vira 20)', () => {
    expect(floor5(24)).toBe(20);
    expect(floor5(25)).toBe(25);
    expect(floor5(4)).toBe(0);
  });
});

describe('soma das pontas e pontos da mesa', () => {
  it('saída carroça de 5 sozinha vale 10', () => {
    const b = openBoard(T('5-5'));
    expect(endsSum(b)).toBe(10);
    expect(tablePoints(b)).toBe(10);
  });

  it('carroça de sena sozinha soma 12 e não pontua', () => {
    expect(tablePoints(openBoard(T('6-6')))).toBe(0);
  });

  it('lado do bucho ainda vazio conta a carroça inteira', () => {
    let b = openBoard(T('6-6'));
    b = place(b, T('3-6'), 'right');
    expect(endsSum(b)).toBe(12 + 3);
    expect(tablePoints(b)).toBe(15);
  });

  it('carroça na ponta conta os dois lados', () => {
    let b = openBoard(T('6-6'));
    b = place(b, T('3-6'), 'right');
    b = place(b, T('4-6'), 'left');
    b = place(b, T('3-3'), 'right');
    expect(endsSum(b)).toBe(4 + 6);
    expect(tablePoints(b)).toBe(10);
  });

  it('o bucho só pode ser furado depois dos dois lados da saída', () => {
    let b = openBoard(T('6-6'));
    expect(openArms(b, true)).toEqual(['left', 'right']);
    b = place(b, T('3-6'), 'right');
    expect(openArms(b, true)).toEqual(['left', 'right']);
    b = place(b, T('4-6'), 'left');
    expect(openArms(b, true)).toEqual(['left', 'right', 'up', 'down']);
    b = place(b, T('5-6'), 'up');
    expect(endsSum(b)).toBe(4 + 3 + 5);
  });

  it('saída que não é carroça não tem bucho', () => {
    const b = openBoard(T('2-5'));
    expect(openArms(b, true)).toEqual(['left', 'right']);
    expect(endsSum(b)).toBe(7);
  });
});
