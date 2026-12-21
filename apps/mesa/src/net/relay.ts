/**
 * Plano B de rede: retransmissão criptografada por broker MQTT público (WSS).
 *
 * Por que existe: a ligação direta WebRTC entre celulares falha em parte das redes
 * (4G/5G de operadora, NAT simétrico, Wi-Fi corporativo) e os servidores TURN gratuitos
 * não são confiáveis. WebSocket seguro (porta 443) passa em praticamente qualquer rede.
 *
 * Segurança: anfitrião e convidado trocam chaves ECDH P-256 efêmeras e cifram tudo com
 * AES-GCM 256. O broker público só enxerga o código da sala e bytes cifrados.
 *
 * Tópicos (código da sala já saneado: A-Z e 2-9):
 *   lgdomino/v1/<CODIGO>/h          caixa de entrada do anfitrião
 *   lgdomino/v1/<CODIGO>/g/<cid>    caixa de entrada de cada convidado
 */
import { MiniMqtt } from './mqtt';

export interface Broker { url: string; user?: string; pass?: string }

/**
 * Brokers públicos gratuitos, em ordem de preferência. Os dois primeiros usam a porta 443
 * (a mesma de qualquer site), que passa até em Wi-Fi de empresa e hotel. Usuário/senha são
 * os públicos, divulgados pelo próprio serviço — não são credenciais nossas.
 * `?broker=ws://…` força um broker (testes locais).
 */
export function brokerList(): Broker[] {
  const forced = new URLSearchParams(location.search).get('broker');
  if (forced) return [{ url: forced }];
  return [
    { url: 'wss://public.cloud.shiftr.io', user: 'public', pass: 'public' },
    { url: 'wss://demo.tbmq.io/mqtt', user: 'demo' },
    { url: 'wss://broker.emqx.io:8084/mqtt' },
  ];
}

const MAX_PAYLOAD = 256 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(buf: ArrayBuffer | Uint8Array): string {
  const a = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s);
}
function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const a = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return a;
}
function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

async function newKeyPair(): Promise<{ priv: CryptoKey; pub: string }> {
  const kp = await crypto.subtle.generateKey(ECDH, false, ['deriveKey']);
  return { priv: kp.privateKey, pub: b64(await crypto.subtle.exportKey('raw', kp.publicKey)) };
}
async function sharedKey(priv: CryptoKey, otherPub: string): Promise<CryptoKey> {
  const pub = await crypto.subtle.importKey('raw', unb64(otherPub), ECDH, false, []);
  return crypto.subtle.deriveKey({ name: 'ECDH', public: pub }, priv, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(key: CryptoKey, ad: string, msg: unknown): Promise<{ iv: string; x: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(ad) }, key, enc.encode(JSON.stringify(msg)));
  return { iv: b64(iv), x: b64(ct) };
}
async function unseal(key: CryptoKey, ad: string, iv: string, x: string): Promise<unknown> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(ad) }, key, unb64(x));
  return JSON.parse(dec.decode(pt));
}

/** Conexão com a mesma "cara" de uma DataConnection do PeerJS (on/open/send/close). */
export class RelayLink {
  open = false;
  readonly kind = 'relay';
  private handlers: Record<string, ((a?: unknown) => void)[]> = {};
  sender: (m: unknown) => void = () => {};
  closer: () => void = () => {};

  on(ev: 'open' | 'data' | 'close' | 'error', cb: (a?: unknown) => void): void {
    (this.handlers[ev] ??= []).push(cb);
  }
  emit(ev: string, a?: unknown): void {
    for (const cb of this.handlers[ev] ?? []) { try { cb(a); } catch { /* nada */ } }
  }
  send(m: unknown): void { if (this.open) this.sender(m); }
  close(): void { this.closer(); }
  private ended = false;
  /** Encerra e avisa os ouvintes uma única vez. */
  end(ev: 'close' | 'error' = 'close'): void {
    if (this.ended) return;
    this.ended = true;
    this.open = false;
    this.emit(ev);
  }
}

const topicBase = (code: string): string => `lgdomino/v1/${code}/`;

// ---------------------------------------------------------------------------
// Anfitrião: escuta em todos os brokers e cria um RelayLink por convidado.
// ---------------------------------------------------------------------------
interface HostGuest { link: RelayLink; key: Promise<CryptoKey>; client: MiniMqtt; inN: number; outN: number; ok: string; tx: Promise<unknown>; rx: Promise<unknown> }

export class RelayHost {
  private clients: MiniMqtt[] = [];
  private guests = new Map<string, HostGuest>();
  private keys: Promise<{ priv: CryptoKey; pub: string }> | null = null;
  private stopped = false;

  constructor(private code: string, private onLink: (l: RelayLink) => void) {}

  start(): void {
    if (typeof crypto === 'undefined' || !crypto.subtle) return; // sem HTTPS: só WebRTC
    this.keys = newKeyPair();
    for (const b of brokerList()) this.run(b, 0);
  }

  private async run(b: Broker, tries: number): Promise<void> {
    if (this.stopped) return;
    const c = new MiniMqtt(b.url, b.user, b.pass);
    c.onMessage = (topic, payload) => { if (topic === topicBase(this.code) + 'h') void this.inbound(c, payload); };
    c.onClose = () => {
      this.clients = this.clients.filter((x) => x !== c);
      if (!this.stopped) setTimeout(() => this.run(b, 0), 2000);
    };
    try {
      await c.connect();
      await c.subscribe(topicBase(this.code) + 'h');
      if (this.stopped) { c.onClose = () => {}; c.close(); return; }
      this.clients.push(c);
    } catch {
      c.onClose = () => {};
      c.close();
      if (!this.stopped) setTimeout(() => this.run(b, tries + 1), Math.min(3000 + tries * 2000, 20000));
    }
  }

  private async inbound(c: MiniMqtt, payload: string): Promise<void> {
    if (payload.length > MAX_PAYLOAD || !this.keys) return;
    let m: { k?: string; c?: string; p?: string; n?: number; iv?: string; x?: string };
    try { m = JSON.parse(payload); } catch { return; }
    const cid = typeof m.c === 'string' && /^[0-9a-f]{16}$/.test(m.c) ? m.c : null;
    if (!cid) return;
    const toGuest = topicBase(this.code) + 'g/' + cid;
    if (m.k === 'hi' && typeof m.p === 'string' && m.p.length < 200) {
      const known = this.guests.get(cid);
      if (known) { if (known.client === c) c.publish(toGuest, known.ok); return; }
      if (this.guests.size >= 12) return;
      const { priv, pub } = await this.keys;
      const key = sharedKey(priv, m.p);
      try { await key; } catch { return; }
      const link = new RelayLink();
      const g: HostGuest = { link, key, client: c, inN: 0, outN: 0, ok: JSON.stringify({ k: 'ok', p: pub }), tx: Promise.resolve(), rx: Promise.resolve() };
      this.guests.set(cid, g);
      // Fila: cifrar é assíncrono, e a ordem das mensagens precisa ser mantida.
      link.sender = (msg) => {
        g.tx = g.tx.then(async () => {
          const n = ++g.outN;
          const s = await seal(await key, cid + '|h>g|' + n, msg);
          g.client.publish(toGuest, JSON.stringify({ k: 'd', n, ...s }));
        }).catch(() => {});
      };
      link.closer = () => {
        if (this.guests.get(cid) === g) this.guests.delete(cid);
        g.client.publish(toGuest, JSON.stringify({ k: 'bye' }));
        link.end('close');
      };
      this.onLink(link);
      c.publish(toGuest, g.ok);
      link.open = true;
      link.emit('open');
      return;
    }
    const g = this.guests.get(cid);
    if (!g) return;
    if (m.k === 'd' && typeof m.n === 'number' && typeof m.iv === 'string' && typeof m.x === 'string') {
      const n = m.n, iv = m.iv, x = m.x;
      g.rx = g.rx.then(async () => {
        if (n <= g.inN) return; // repetida
        const data = await unseal(await g.key, cid + '|g>h|' + n, iv, x);
        g.inN = n;
        g.link.emit('data', data);
      }).catch(() => { /* cifra inválida: ignora */ });
    } else if (m.k === 'bye') {
      this.guests.delete(cid);
      g.link.end('close');
    }
  }

  stop(): void {
    this.stopped = true;
    for (const g of this.guests.values()) g.link.close();
    this.guests.clear();
    for (const c of this.clients) { c.onClose = () => {}; c.close(); }
    this.clients = [];
  }
}

// ---------------------------------------------------------------------------
// Convidado: tenta cada broker até o anfitrião responder.
// ---------------------------------------------------------------------------
export function openRelayLink(code: string): RelayLink {
  const link = new RelayLink();
  let client: MiniMqtt | null = null;
  let cancelled = false;
  const cid = randomId();
  const base = topicBase(code);
  link.closer = () => {
    cancelled = true;
    if (client) {
      if (link.open) client.publish(base + 'h', JSON.stringify({ k: 'bye', c: cid }));
      client.onClose = () => {};
      client.close();
    }
    link.end('close');
  };
  if (typeof crypto === 'undefined' || !crypto.subtle) { setTimeout(() => link.end('error'), 0); return link; }

  void (async () => {
    const mine = await newKeyPair();
    for (const b of brokerList()) {
      if (cancelled) return;
      const c = new MiniMqtt(b.url, b.user, b.pass);
      client = c;
      let key: CryptoKey | null = null;
      let inN = 0;
      let outN = 0;
      let rx: Promise<unknown> = Promise.resolve();
      let tx: Promise<unknown> = Promise.resolve();
      const answered = new Promise<boolean>((resolve) => {
        c.onMessage = (topic, payload) => {
          if (topic !== base + 'g/' + cid || payload.length > MAX_PAYLOAD) return;
          let m: { k?: string; p?: string; n?: number; iv?: string; x?: string };
          try { m = JSON.parse(payload); } catch { return; }
          if (m.k === 'ok' && typeof m.p === 'string' && !key) {
            sharedKey(mine.priv, m.p).then((k) => { key = k; resolve(true); }, () => {});
          } else if (m.k === 'd' && key && typeof m.n === 'number' && typeof m.iv === 'string' && typeof m.x === 'string') {
            const n = m.n, iv = m.iv, x = m.x, k = key;
            rx = rx.then(async () => {
              if (n <= inN) return;
              const data = await unseal(k, cid + '|h>g|' + n, iv, x);
              inN = n;
              link.emit('data', data);
            }).catch(() => {});
          } else if (m.k === 'bye' && link.open) {
            c.onClose = () => {};
            c.close();
            link.end('close');
          }
        };
        setTimeout(() => resolve(false), 9000);
      });
      try {
        await c.connect();
        await c.subscribe(base + 'g/' + cid);
      } catch {
        c.onClose = () => {};
        c.close();
        continue;
      }
      // Repete o "oi" até o anfitrião responder (mensagens QoS 0 podem se perder).
      const hi = JSON.stringify({ k: 'hi', c: cid, p: mine.pub });
      c.publish(base + 'h', hi);
      const again = setInterval(() => { if (!key) c.publish(base + 'h', hi); }, 1500);
      const ok = await answered;
      clearInterval(again);
      if (cancelled) { c.onClose = () => {}; c.close(); return; }
      if (!ok || !key) { c.onClose = () => {}; c.close(); continue; }
      const k = key;
      c.onClose = () => link.end('close');
      link.sender = (msg) => {
        tx = tx.then(async () => {
          const n = ++outN;
          const s = await seal(k, cid + '|g>h|' + n, msg);
          c.publish(base + 'h', JSON.stringify({ k: 'd', c: cid, n, ...s }));
        }).catch(() => {});
      };
      link.open = true;
      link.emit('open');
      return;
    }
    if (!cancelled) link.end('error');
  })();
  return link;
}
