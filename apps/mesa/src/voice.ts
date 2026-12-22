/**
 * Chamada de voz da mesa, sem serviço externo.
 *
 * O áudio do microfone é reduzido para 8 kHz (qualidade de telefone), comprimido em
 * IMA ADPCM (4 bits por amostra, ~32 kbit/s) em quadros de 100 ms e enviado pela MESMA
 * conexão da sala — ligação direta ou retransmissor criptografado. Assim a voz funciona
 * em qualquer rede em que o jogo funciona. O anfitrião redistribui para quem está na chamada.
 *
 * Só transmite quando há voz (detector de fala), para economizar dados. Para reduzir eco
 * no viva-voz, enquanto chega a voz de outra pessoa o microfone só passa fala bem mais alta
 * (meio-duplex). Com fone de ouvido o som fica melhor.
 */

const RATE = 8000;
const FRAME = 800; // 100 ms

// ---------------------------------------------------------------------------
// IMA ADPCM
// ---------------------------------------------------------------------------
const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Codifica um quadro. Cabeçalho de 3 bytes (preditor e índice) deixa cada quadro independente. */
export function encodeAdpcm(pcm: Int16Array): Uint8Array {
  let pred = pcm[0] ?? 0;
  let index = 0;
  const out = new Uint8Array(3 + Math.ceil(pcm.length / 2));
  out[0] = pred & 255;
  out[1] = (pred >> 8) & 255;
  out[2] = index;
  for (let i = 0; i < pcm.length; i++) {
    const step = STEP[index]!;
    let diff = pcm[i]! - pred;
    let code = 0;
    if (diff < 0) { code = 8; diff = -diff; }
    let delta = step >> 3;
    if (diff >= step) { code |= 4; diff -= step; delta += step; }
    if (diff >= step >> 1) { code |= 2; diff -= step >> 1; delta += step >> 1; }
    if (diff >= step >> 2) { code |= 1; delta += step >> 2; }
    pred = clamp(code & 8 ? pred - delta : pred + delta, -32768, 32767);
    index = clamp(index + INDEX[code]!, 0, 88);
    const o = 3 + (i >> 1);
    out[o] = i & 1 ? out[o]! | (code << 4) : code;
  }
  return out;
}

export function decodeAdpcm(buf: Uint8Array): Int16Array {
  if (buf.length < 4) return new Int16Array(0);
  let pred = (buf[0]! | (buf[1]! << 8)) << 16 >> 16;
  let index = clamp(buf[2]!, 0, 88);
  const n = (buf.length - 3) * 2;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const byte = buf[3 + (i >> 1)]!;
    const code = i & 1 ? byte >> 4 : byte & 15;
    const step = STEP[index]!;
    let delta = step >> 3;
    if (code & 4) delta += step;
    if (code & 2) delta += step >> 1;
    if (code & 1) delta += step >> 2;
    pred = clamp(code & 8 ? pred - delta : pred + delta, -32768, 32767);
    index = clamp(index + INDEX[code]!, 0, 88);
    out[i] = pred;
  }
  return out;
}

function toB64(a: Uint8Array): string {
  let s = '';
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]!);
  return btoa(s);
}
function fromB64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return a;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Motor de voz
// ---------------------------------------------------------------------------
export class VoiceEngine {
  /** Quadro pronto para enviar (base64). */
  onFrame: (b64: string) => void = () => {};
  /** Mudou quem está falando (para o indicador). */
  onSpeaking: (seat: number, talking: boolean) => void = () => {};
  active = false;
  muted = false;
  /** Quadros enviados e recebidos (testes e diagnóstico). */
  stats = { sent: 0, heard: 0 };

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private proc: ScriptProcessorNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private acc = 0;
  private accN = 0;
  private phase = 0;
  private pending = new Float32Array(FRAME);
  private pendingN = 0;
  private floor = 0.01;
  private hang = 0;
  private remoteUntil = 0;
  private nextTime = new Map<number, number>();
  private talkTimers = new Map<number, number>();
  private out: GainNode | null = null;

  /** Precisa ser chamado a partir de um toque (exigência do iPhone para áudio e microfone). */
  async start(): Promise<void> {
    if (this.active) return;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = this.ctx ?? new AC();
    this.ctx = ctx;
    void ctx.resume();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('sem-microfone');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false,
    });
    this.stream = stream;
    await ctx.resume();
    this.out = ctx.createGain();
    this.out.gain.value = 1;
    this.out.connect(ctx.destination);
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const silent = ctx.createGain();
    silent.gain.value = 0;
    proc.onaudioprocess = (e) => this.capture(e.inputBuffer.getChannelData(0), ctx.sampleRate);
    src.connect(proc);
    proc.connect(silent);
    silent.connect(ctx.destination); // sem isso alguns navegadores não chamam o processador
    this.src = src;
    this.proc = proc;
    this.active = true;
  }

  stop(): void {
    this.active = false;
    try { this.proc?.disconnect(); } catch { /* nada */ }
    try { this.src?.disconnect(); } catch { /* nada */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.proc = null;
    this.src = null;
    this.nextTime.clear();
  }

  setMuted(m: boolean): void { this.muted = m; }

  private capture(input: Float32Array, sr: number): void {
    const ratio = RATE / sr;
    for (let i = 0; i < input.length; i++) {
      this.acc += input[i]!;
      this.accN++;
      this.phase += ratio;
      if (this.phase >= 1) {
        this.phase -= 1;
        this.pending[this.pendingN++] = this.acc / this.accN;
        this.acc = 0;
        this.accN = 0;
        if (this.pendingN === FRAME) { this.frame(this.pending); this.pendingN = 0; }
      }
    }
  }

  private frame(f: Float32Array): void {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i]! * f[i]!;
    const rms = Math.sqrt(sum / f.length);
    const now = this.ctx?.currentTime ?? 0;
    const echoGuard = now < this.remoteUntil;
    const threshold = echoGuard ? Math.max(0.05, this.floor * 6) : Math.max(0.012, this.floor * 3);
    if (rms > threshold) this.hang = 5; // continua 0,5 s depois da última fala
    else {
      if (this.hang > 0) this.hang--;
      if (!echoGuard) this.floor = this.floor * 0.98 + Math.min(rms, 0.05) * 0.02;
    }
    if (this.muted || this.hang <= 0) return;
    const pcm = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) pcm[i] = clamp(Math.round(f[i]! * 32767), -32768, 32767);
    this.stats.sent++;
    this.onFrame(toB64(encodeAdpcm(pcm)));
    // -1 = o próprio aparelho (indicador "você está falando").
    this.onSpeaking(-1, true);
    clearTimeout(this.talkTimers.get(-1));
    this.talkTimers.set(-1, window.setTimeout(() => this.onSpeaking(-1, false), 350));
  }

  /** Toca um quadro recebido de outro assento. */
  play(seat: number, b64: string): void {
    const ctx = this.ctx;
    if (!this.active || !ctx || !this.out || b64.length > 2000) return;
    const bytes = fromB64(b64);
    if (!bytes) return;
    const pcm = decodeAdpcm(bytes);
    if (!pcm.length) return;
    this.stats.heard++;
    const sr = ctx.sampleRate;
    const n = Math.round((pcm.length * sr) / RATE);
    const buf = ctx.createBuffer(1, n, sr);
    const ch = buf.getChannelData(0);
    const step = RATE / sr;
    for (let i = 0; i < n; i++) {
      const x = i * step;
      const j = Math.floor(x);
      const t = x - j;
      const a = pcm[j] ?? 0;
      const b = pcm[Math.min(j + 1, pcm.length - 1)] ?? a;
      ch[i] = (a + (b - a) * t) / 32768;
    }
    const now = ctx.currentTime;
    let at = this.nextTime.get(seat) ?? 0;
    if (at < now + 0.02) at = now + 0.15; // pequeno buffer contra oscilação da rede
    if (at > now + 0.8) return; // atrasou demais: descarta para não acumular atraso
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(this.out);
    node.start(at);
    this.nextTime.set(seat, at + buf.duration);
    this.remoteUntil = Math.max(this.remoteUntil, at + buf.duration + 0.15);
    this.onSpeaking(seat, true);
    clearTimeout(this.talkTimers.get(seat));
    this.talkTimers.set(seat, window.setTimeout(() => this.onSpeaking(seat, false), Math.max(300, (at + buf.duration - now) * 1000 + 250)));
  }
}

/** O aparelho consegue usar o microfone nesta página? */
export function voiceSupported(): boolean {
  return !!navigator.mediaDevices?.getUserMedia && isSecureContext;
}
