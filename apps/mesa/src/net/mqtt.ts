/**
 * Cliente MQTT 3.1.1 mínimo sobre WebSocket (QoS 0), sem dependências.
 *
 * Usado só como plano B: quando a ligação direta WebRTC entre os celulares não abre
 * (redes móveis, NAT restritivo), as mensagens passam por um broker MQTT público e
 * gratuito via WSS — o mesmo tipo de conexão que qualquer site usa. O conteúdo vai
 * criptografado de ponta a ponta (ver relay.ts); o broker só vê bytes embaralhados.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function str(s: string): Uint8Array {
  const b = enc.encode(s);
  const out = new Uint8Array(2 + b.length);
  out[0] = b.length >> 8;
  out[1] = b.length & 255;
  out.set(b, 2);
  return out;
}

function varint(n: number): number[] {
  const out: number[] = [];
  do {
    let d = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) d |= 128;
    out.push(d);
  } while (n > 0);
  return out;
}

function packet(first: number, ...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((s, p) => s + p.length, 0);
  const head = [first, ...varint(len)];
  const out = new Uint8Array(head.length + len);
  out.set(head, 0);
  let o = head.length;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export class MiniMqtt {
  private ws: WebSocket | null = null;
  private buf = new Uint8Array(0);
  private pid = 1;
  private pingTimer = 0;
  private subAcks = new Map<number, () => void>();
  connected = false;
  onMessage: (topic: string, payload: string) => void = () => {};
  onClose: () => void = () => {};

  constructor(readonly url: string, private user?: string, private pass?: string) {}

  connect(timeoutMs = 6000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let done = false;
      const fail = (why: string): void => { if (!done) { done = true; this.close(); reject(new Error(why)); } };
      const t = setTimeout(() => fail('timeout'), timeoutMs);
      let ws: WebSocket;
      try { ws = new WebSocket(this.url, ['mqtt']); } catch { clearTimeout(t); reject(new Error('ws')); return; }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        const id = 'lgd' + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
        // "MQTT", nível 4, sessão limpa, keep-alive 30 s (+ usuário/senha públicos do broker, se houver).
        const flags = 2 | (this.user ? 0x80 : 0) | (this.pass ? 0x40 : 0);
        const vh = new Uint8Array([0, 4, 77, 81, 84, 84, 4, flags, 0, 30]);
        const extra = [...(this.user ? [str(this.user)] : []), ...(this.pass ? [str(this.pass)] : [])];
        ws.send(packet(0x10, vh, str(id), ...extra));
      };
      ws.onmessage = (e) => {
        const data = new Uint8Array(e.data as ArrayBuffer);
        const merged = new Uint8Array(this.buf.length + data.length);
        merged.set(this.buf, 0);
        merged.set(data, this.buf.length);
        this.buf = merged;
        this.parse((ok) => {
          if (done) return;
          done = true;
          clearTimeout(t);
          if (!ok) { this.close(); reject(new Error('recusado')); return; }
          this.connected = true;
          this.pingTimer = window.setInterval(() => this.raw(new Uint8Array([0xc0, 0])), 20000);
          resolve();
        });
      };
      ws.onerror = () => fail('ws');
      ws.onclose = () => {
        const was = this.connected;
        this.connected = false;
        clearInterval(this.pingTimer);
        if (!done) fail('fechou');
        else if (was) this.onClose();
      };
    });
  }

  private parse(onConnack: (ok: boolean) => void): void {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      let len = 0, mult = 1, i = 1;
      for (;;) {
        if (i >= b.length) return;
        const d = b[i++];
        len += (d & 127) * mult;
        mult *= 128;
        if (!(d & 128)) break;
        if (i > 4) { this.close(); return; }
      }
      if (b.length < i + len) return;
      const type = b[0] >> 4;
      const body = b.subarray(i, i + len);
      this.buf = b.slice(i + len);
      if (type === 2) onConnack(body[1] === 0);
      else if (type === 9) {
        const id = (body[0] << 8) | body[1];
        const cb = this.subAcks.get(id);
        this.subAcks.delete(id);
        cb?.();
      } else if (type === 3) {
        const qos = (b[0] >> 1) & 3;
        const tl = (body[0] << 8) | body[1];
        const topic = dec.decode(body.subarray(2, 2 + tl));
        const start = 2 + tl + (qos > 0 ? 2 : 0);
        try { this.onMessage(topic, dec.decode(body.subarray(start))); } catch { /* mensagem ruim: ignora */ }
      }
    }
  }

  private raw(p: Uint8Array): boolean {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) { this.ws.send(p); return true; }
    } catch { /* caiu */ }
    return false;
  }

  subscribe(topic: string, timeoutMs = 5000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const id = this.pid++ & 0xffff || 1;
      const t = setTimeout(() => { this.subAcks.delete(id); reject(new Error('suback')); }, timeoutMs);
      this.subAcks.set(id, () => { clearTimeout(t); resolve(); });
      if (!this.raw(packet(0x82, new Uint8Array([id >> 8, id & 255]), str(topic), new Uint8Array([0])))) {
        clearTimeout(t);
        this.subAcks.delete(id);
        reject(new Error('offline'));
      }
    });
  }

  publish(topic: string, payload: string): boolean {
    return this.raw(packet(0x30, str(topic), enc.encode(payload)));
  }

  close(): void {
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    const was = this.connected;
    this.connected = false;
    try { if (ws.readyState === WebSocket.OPEN) ws.send(new Uint8Array([0xe0, 0])); } catch { /* nada */ }
    try { ws.close(); } catch { /* nada */ }
    ws.onclose = null;
    if (was) this.onClose();
  }
}
