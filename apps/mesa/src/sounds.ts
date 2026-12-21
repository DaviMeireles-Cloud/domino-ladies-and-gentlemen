/**
 * Efeitos sonoros sintetizados no próprio aparelho (Web Audio), sem arquivos de áudio:
 * batida da pedra na mesa, pontos, galo (cacarejo), batida do "passo", distribuição das
 * pedras, aviso de "sua vez" e erro. Tudo leve e sem download.
 */
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let enabled = true;

export function setSound(on: boolean): void { enabled = on; }
export function soundOn(): boolean { return enabled; }

function audio(): AudioContext | null {
  if (!enabled) return null;
  try {
    if (!ctx) {
      ctx = new AudioContext();
      master = ctx.createGain();
      master.gain.value = 0.9;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp).connect(ctx.destination);
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch { return null; }
}

/** O navegador só libera o som depois de um toque: destrava no primeiro toque na tela. */
export function unlockOnFirstTouch(): void {
  const go = (): void => { audio(); removeEventListener('pointerdown', go); };
  addEventListener('pointerdown', go);
}

function noiseBuffer(a: AudioContext, seconds: number): AudioBuffer {
  const buf = a.createBuffer(1, Math.max(1, Math.floor(a.sampleRate * seconds)), a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function vibrate(ms: number | number[]): void {
  try { navigator.vibrate?.(ms); } catch { /* sem vibração */ }
}

/** Uma batida seca de pedra (marfim) na mesa de madeira. */
function hit(a: AudioContext, t: number, strength: number): void {
  // Estalo: ruído curto filtrado nos agudos.
  const n = a.createBufferSource();
  n.buffer = noiseBuffer(a, 0.05);
  const bp = a.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 3200;
  bp.Q.value = 1.6;
  const hp = a.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 1200;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.55 * strength, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
  n.connect(hp).connect(bp).connect(g).connect(master!);
  n.start(t);
  n.stop(t + 0.06);
  // Corpo: o "toc" grave da madeira.
  const o = a.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(260, t);
  o.frequency.exponentialRampToValueAtTime(140, t + 0.07);
  const og = a.createGain();
  og.gain.setValueAtTime(0.0001, t);
  og.gain.exponentialRampToValueAtTime(0.5 * strength, t + 0.003);
  og.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
  o.connect(og).connect(master!);
  o.start(t);
  o.stop(t + 0.1);
}

/** Pedra batendo na mesa (com um pequeno quique). */
export function playClack(strength = 1): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.005;
  hit(a, t, strength);
  hit(a, t + 0.038, strength * 0.28);
  vibrate(12);
}

/** Pedra tocando na mão (levantar ou soltar). */
export function playTick(): void {
  const a = audio();
  if (!a) return;
  hit(a, a.currentTime + 0.003, 0.18);
}

/** Pontos marcados: duas notas claras, como fichas. */
export function playPoints(big = false): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.01;
  const notes = big ? [784, 988, 1319] : [988, 1319];
  notes.forEach((f, i) => {
    const st = t + i * 0.085;
    for (const [mult, vol, type] of [[1, 0.22, 'sine'], [2, 0.05, 'triangle']] as const) {
      const o = a.createOscillator();
      o.type = type;
      o.frequency.value = f * mult;
      const g = a.createGain();
      g.gain.setValueAtTime(0.0001, st);
      g.gain.exponentialRampToValueAtTime(vol, st + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, st + 0.42);
      o.connect(g).connect(master!);
      o.start(st);
      o.stop(st + 0.45);
    }
  });
  vibrate([10, 40, 10]);
}

/** Galo: cacarejo "có-có-ri-cóóó" sintetizado (quatro sílabas, a última longa). */
export function playRooster(): void {
  const a = audio();
  if (!a) return;
  const t0 = a.currentTime + 0.02;
  // [início, duração, freq. inicial, pico, final]
  const syllables: [number, number, number, number, number][] = [
    [0.0, 0.12, 560, 780, 700],
    [0.17, 0.11, 640, 820, 740],
    [0.33, 0.2, 720, 960, 900],
    [0.6, 0.78, 860, 1120, 620],
  ];
  const out = a.createGain();
  out.gain.value = 0.32;
  // Formantes que dão a "voz" de ave.
  const f1 = a.createBiquadFilter();
  f1.type = 'bandpass';
  f1.frequency.value = 1350;
  f1.Q.value = 3.2;
  const f2 = a.createBiquadFilter();
  f2.type = 'bandpass';
  f2.frequency.value = 2600;
  f2.Q.value = 5;
  const lp = a.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 4200;
  const mix = a.createGain();
  mix.connect(f1).connect(lp);
  mix.connect(f2).connect(lp);
  lp.connect(out).connect(master!);

  for (const [st, dur, fa, fp, fz] of syllables) {
    const t = t0 + st;
    const env = a.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(1, t + 0.025);
    env.gain.setValueAtTime(1, t + dur * 0.75);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    env.connect(mix);
    for (const [mult, vol, type] of [[1, 0.9, 'sawtooth'], [2, 0.35, 'square']] as const) {
      const o = a.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(fa * mult, t);
      o.frequency.linearRampToValueAtTime(fp * mult, t + dur * 0.35);
      o.frequency.linearRampToValueAtTime(fz * mult, t + dur);
      // Aspereza da garganta: vibrato rápido.
      const lfo = a.createOscillator();
      lfo.frequency.value = 34;
      const lg = a.createGain();
      lg.gain.value = 22 * mult;
      lfo.connect(lg).connect(o.frequency);
      const g = a.createGain();
      g.gain.value = vol;
      o.connect(g).connect(env);
      o.start(t);
      lfo.start(t);
      o.stop(t + dur + 0.02);
      lfo.stop(t + dur + 0.02);
    }
    // Sopro.
    const n = a.createBufferSource();
    n.buffer = noiseBuffer(a, dur);
    const nb = a.createBiquadFilter();
    nb.type = 'bandpass';
    nb.frequency.value = 2800;
    nb.Q.value = 1.2;
    const ng = a.createGain();
    ng.gain.value = 0.12;
    n.connect(nb).connect(ng).connect(env);
    n.start(t);
    n.stop(t + dur);
  }
  vibrate([30, 60, 30, 60, 120]);
}

/** "Passo": duas batidas dos dedos na mesa. */
export function playKnock(): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.01;
  for (const dt of [0, 0.13]) {
    const o = a.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(150, t + dt);
    o.frequency.exponentialRampToValueAtTime(85, t + dt + 0.09);
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, t + dt);
    g.gain.exponentialRampToValueAtTime(0.7, t + dt + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.12);
    o.connect(g).connect(master!);
    o.start(t + dt);
    o.stop(t + dt + 0.13);
    const n = a.createBufferSource();
    n.buffer = noiseBuffer(a, 0.03);
    const lp = a.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    const ng = a.createGain();
    ng.gain.setValueAtTime(0.35, t + dt);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.03);
    n.connect(lp).connect(ng).connect(master!);
    n.start(t + dt);
  }
  vibrate([15, 100, 15]);
}

/** Pedras sendo distribuídas (embaralhar e dar as cartas). */
export function playDeal(): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.02;
  for (let i = 0; i < 7; i++) hit(a, t + i * 0.075 + Math.random() * 0.015, 0.16 + Math.random() * 0.06);
}

/** Pedras sendo mexidas na mesa (barulho de várias pedras batendo umas nas outras). */
export function playShuffle(seconds = 1.4): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.02;
  const n = Math.round(seconds * 26);
  for (let i = 0; i < n; i++) hit(a, t + Math.random() * seconds, 0.08 + Math.random() * 0.16);
  vibrate([20, 60, 20, 60, 20]);
}

/** Aviso discreto de que chegou a sua vez. */
export function playYourTurn(): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.01;
  const o = a.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(660, t);
  o.frequency.exponentialRampToValueAtTime(990, t + 0.12);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  o.connect(g).connect(master!);
  o.start(t);
  o.stop(t + 0.32);
  vibrate(25);
}

/** Erro: um "tum" baixo e curto. */
export function playError(): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.01;
  const o = a.createOscillator();
  o.type = 'triangle';
  o.frequency.value = 150;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  o.connect(g).connect(master!);
  o.start(t);
  o.stop(t + 0.18);
  vibrate([20, 40, 20]);
}

/** Últimos segundos da vez: tique leve. */
export function playTimerTick(): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.005;
  const o = a.createOscillator();
  o.type = 'square';
  o.frequency.value = 1800;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.04, t + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
  o.connect(g).connect(master!);
  o.start(t);
  o.stop(t + 0.05);
}
