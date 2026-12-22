/**
 * Transporte WebRTC com PeerJS (carregado pela CDN em index.html, objeto global `Peer`).
 *
 * Topologia estrela: o anfitrião registra o ID "domino-XXXX" no servidor de sinalização
 * do PeerJS; cada convidado abre UMA conexão direta com ele. Depois do aperto de mãos,
 * os dados passam direto entre os celulares (WebRTC), sem servidor nosso no meio.
 */
import { PEER_PREFIX, PROTOCOL, type GuestMessage, type HostMessage } from './protocol';
import { openRelayLink, RelayHost } from './relay';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const Peer: any;
type DataConnection = any;

export function peerAvailable(): boolean {
  return typeof Peer !== 'undefined';
}

/** Opções do PeerJS. `?servidor=host:porta` aponta para um PeerServer próprio (usado nos testes). */
function peerOptions(token?: string): Record<string, unknown> {
  const q = new URLSearchParams(location.search).get('servidor');
  const base: Record<string, unknown> = {
    debug: 0,
    // Vários STUN (descobrem o endereço público) + TURN gratuito do PeerJS. Se mesmo assim a
    // ligação direta não abrir, o convidado cai no retransmissor (relay.ts).
    config: {
      iceServers: [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
      ],
      sdpSemantics: 'unified-plan',
    },
  };
  // Mesmo token = o servidor de sinalização devolve o mesmo código ao anfitrião que recarregou.
  if (token) base.token = token;
  if (q) {
    const [host, port] = q.split(':');
    Object.assign(base, { host, port: Number(port || 9000), path: '/', secure: false });
  }
  return base;
}

const PING_EVERY = 4000;
const LOST_AFTER = 13000;

// ---------------------------------------------------------------------------
// Anfitrião
// ---------------------------------------------------------------------------
export interface HostHandlers {
  onHello(conn: DataConnection, jogadorId: string, nome: string): void;
  onAction(conn: DataConnection, raw: unknown): void;
  onLeave(conn: DataConnection): void;
  onStatus(text: string, ok: boolean): void;
  /** Chamada de voz: quadro de áudio ou entrada/saída da chamada. */
  onVoice(conn: DataConnection, m: GuestMessage): void;
}

export class HostNet {
  private peer: any;
  private lastSeen = new Map<DataConnection, number>();
  private pingTimer = 0;
  private relay: RelayHost | null = null;

  constructor(private code: string, private h: HostHandlers, private token?: string) {
    // Ao fechar ou recarregar a página, libera o código no servidor de sinalização.
    addEventListener('pagehide', () => { try { this.peer?.disconnect(); } catch { /* nada */ } });
  }

  /** Registra "domino-CODIGO". Rejeita com 'ocupado' se outro aparelho já usa esse código. */
  open(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const peer = new Peer(PEER_PREFIX + this.code, peerOptions(this.token));
      this.peer = peer;
      let opened = false;
      peer.on('open', () => { opened = true; this.h.onStatus('Sala no ar', true); resolve(); });
      peer.on('connection', (conn: DataConnection) => this.accept(conn));
      peer.on('disconnected', () => {
        // Perdeu só o servidor de sinalização: as conexões diretas continuam. Tenta voltar.
        this.h.onStatus('Reconectando a sala…', false);
        setTimeout(() => { try { if (!peer.destroyed) peer.reconnect(); } catch { /* tenta de novo depois */ } }, 1500);
      });
      peer.on('error', (e: any) => {
        if (!opened) {
          reject(e?.type === 'unavailable-id' ? new Error('ocupado') : new Error(e?.type || 'rede'));
          try { peer.destroy(); } catch { /* nada */ }
        } else {
          this.h.onStatus('Instabilidade na conexão', false);
        }
      });
    }).then(() => {
      this.pingTimer = window.setInterval(() => this.heartbeat(), PING_EVERY);
      // Plano B: quem não conseguir a ligação direta entra pelo retransmissor.
      this.relay = new RelayHost(this.code, (link) => this.accept(link));
      this.relay.start();
    });
  }

  private accept(conn: DataConnection): void {
    conn.on('open', () => this.lastSeen.set(conn, Date.now()));
    conn.on('data', (raw: unknown) => {
      this.lastSeen.set(conn, Date.now());
      const m = raw as GuestMessage;
      if (!m || typeof m !== 'object') return;
      if (m.t === 'ola') {
        if (m.v !== PROTOCOL) { this.sendTo(conn, { t: 'recusado', motivo: 'versao' }); return; }
        if (typeof m.jogadorId !== 'string' || m.jogadorId.length < 8 || m.jogadorId.length > 64) return;
        this.h.onHello(conn, m.jogadorId, String(m.nome ?? ''));
      } else if (m.t === 'acao') {
        this.h.onAction(conn, m.acao);
      } else if (m.t === 'voz' || m.t === 'voz-on') {
        this.h.onVoice(conn, m);
      }
    });
    const gone = (): void => { if (this.lastSeen.delete(conn)) this.h.onLeave(conn); };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  private heartbeat(): void {
    const now = Date.now();
    for (const [conn, seen] of this.lastSeen) {
      if (now - seen > LOST_AFTER) {
        this.lastSeen.delete(conn);
        try { conn.close(); } catch { /* já caiu */ }
        this.h.onLeave(conn);
      } else {
        this.sendTo(conn, { t: 'ping', at: now });
      }
    }
  }

  sendTo(conn: DataConnection, msg: HostMessage): void {
    try { if (conn.open) conn.send(msg); } catch { /* conexão caiu; o heartbeat cuida */ }
  }

  close(conn: DataConnection): void {
    this.lastSeen.delete(conn);
    try { conn.close(); } catch { /* nada */ }
  }

  destroy(): void {
    clearInterval(this.pingTimer);
    this.relay?.stop();
    try { this.peer?.destroy(); } catch { /* nada */ }
  }
}

// ---------------------------------------------------------------------------
// Convidado
// ---------------------------------------------------------------------------
export interface GuestHandlers {
  onMessage(m: HostMessage): void;
  onStatus(text: string, ok: boolean): void;
  /** O anfitrião não existe (código errado) ou recusou de vez. */
  onFatal(reason: string): void;
}

/** Quanto esperar a ligação direta antes de tentar também o retransmissor. */
const RELAY_AFTER = 5000;
/** Tempo máximo de uma tentativa (direta + retransmissor) antes de recomeçar. */
const ATTEMPT_LIMIT = 25000;

export class GuestNet {
  private peer: any = null;
  private link: DataConnection = null;
  private pending = new Set<DataConnection>();
  private lastSeen = 0;
  private watch = 0;
  private retryTimer = 0;
  private relayTimer = 0;
  private limitTimer = 0;
  private attempts = 0;
  private cycle = 0;
  private stopped = false;
  private everConnected = false;
  private roomMissing = 0;
  /** Depois que o retransmissor funcionou uma vez, as reconexões vão direto por ele. */
  private relayFirst = new URLSearchParams(location.search).get('rede') === 'retransmissor';
  via: 'direta' | 'retransmissor' | '' = '';

  constructor(private code: string, private jogadorId: string, private nome: string, private h: GuestHandlers) {}

  start(): void {
    this.stopped = false;
    this.connect();
    this.watch = window.setInterval(() => {
      if (this.link && this.link.open && Date.now() - this.lastSeen > LOST_AFTER) {
        this.h.onStatus('Sem resposta do anfitrião, reconectando…', false);
        const l = this.link;
        this.link = null;
        try { l.close(); } catch { /* nada */ }
        this.retry();
      }
    }, 2000);
  }

  private connect(): void {
    if (this.stopped) return;
    const cyc = ++this.cycle;
    this.h.onStatus(this.everConnected ? 'Reconectando…' : 'Conectando à sala…', false);
    if (!this.relayFirst) this.tryDirect(cyc);
    this.relayTimer = window.setTimeout(() => {
      if (cyc !== this.cycle || this.link || this.stopped) return;
      if (!this.relayFirst) this.h.onStatus('Ligação direta demorando, tentando outro caminho…', false);
      this.attach(openRelayLink(this.code), 'retransmissor', cyc);
    }, this.relayFirst ? 0 : RELAY_AFTER);
    // A ligação direta pode ficar muda para sempre (sem abrir nem dar erro): recomeça.
    this.limitTimer = window.setTimeout(() => { if (cyc === this.cycle && !this.link) this.retry(); }, ATTEMPT_LIMIT);
  }

  private tryDirect(cyc: number): void {
    const go = (): void => {
      if (cyc !== this.cycle || this.link || this.stopped) return;
      this.attach(this.peer.connect(PEER_PREFIX + this.code, { reliable: true, serialization: 'json' }), 'direta', cyc);
    };
    if (this.peer && !this.peer.destroyed && this.peer.open) { go(); return; }
    try { this.peer?.destroy(); } catch { /* nada */ }
    let peer: any;
    try { peer = new Peer(peerOptions()); } catch { return; }
    this.peer = peer;
    peer.on('open', go);
    peer.on('disconnected', () => { try { if (!peer.destroyed) peer.reconnect(); } catch { /* nada */ } });
    peer.on('error', (e: any) => {
      // Código que não existe no servidor de sinalização: ninguém criou essa sala.
      if (e?.type !== 'peer-unavailable' || this.everConnected || this.link || this.stopped) return;
      this.roomMissing++;
      if (this.roomMissing >= 2) { this.h.onFatal('sala-nao-encontrada'); this.stop(); return; }
      window.setTimeout(() => { if (!this.link && !this.stopped) this.tryDirect(this.cycle); }, 1500);
    });
  }

  private attach(conn: DataConnection, via: 'direta' | 'retransmissor', cyc: number): void {
    this.pending.add(conn);
    conn.on('open', () => {
      this.pending.delete(conn);
      if (this.stopped || cyc !== this.cycle || this.link) { try { conn.close(); } catch { /* nada */ } return; }
      this.link = conn;
      this.via = via;
      if (via === 'retransmissor') this.relayFirst = true;
      clearTimeout(this.relayTimer);
      clearTimeout(this.limitTimer);
      for (const p of this.pending) { try { p.close(); } catch { /* nada */ } }
      this.pending.clear();
      this.attempts = 0;
      this.roomMissing = 0;
      this.everConnected = true;
      this.lastSeen = Date.now();
      conn.send({ t: 'ola', v: PROTOCOL, jogadorId: this.jogadorId, nome: this.nome } satisfies GuestMessage);
    });
    conn.on('data', (raw: unknown) => {
      if (this.link !== conn) return;
      this.lastSeen = Date.now();
      const m = raw as HostMessage;
      if (!m || typeof m !== 'object') return;
      if (m.t === 'ping') { this.send({ t: 'pong', at: m.at }); return; }
      if (m.t === 'bemvindo') this.h.onStatus(via === 'direta' ? 'Conectado' : 'Conectado (via retransmissor)', true);
      this.h.onMessage(m);
    });
    const gone = (): void => {
      this.pending.delete(conn);
      if (this.link === conn) { this.link = null; this.retry(); return; }
      // Todas as tentativas deste ciclo falharam e o retransmissor já foi tentado: recomeça já.
      if (cyc === this.cycle && !this.link && this.pending.size === 0 && via === 'retransmissor') this.retry();
    };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  private retry(): void {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    clearTimeout(this.relayTimer);
    clearTimeout(this.limitTimer);
    this.cycle++;
    for (const p of this.pending) { try { p.close(); } catch { /* nada */ } }
    this.pending.clear();
    this.attempts++;
    if (!this.everConnected && this.attempts > 3) { this.h.onFatal('sem-conexao'); this.stop(); return; }
    // Anfitrião pode estar recarregando a página: insiste por alguns minutos.
    if (this.attempts > 12) { this.h.onFatal('anfitriao-sumiu'); this.stop(); return; }
    this.h.onStatus('Reconectando…', false);
    this.retryTimer = window.setTimeout(() => this.connect(), Math.min(800 + this.attempts * 500, 4000));
  }

  send(m: GuestMessage): void {
    try { if (this.link?.open) this.link.send(m); } catch { /* reconecta sozinho */ }
  }

  get connected(): boolean { return !!this.link?.open; }

  stop(): void {
    this.stopped = true;
    clearInterval(this.watch);
    clearTimeout(this.retryTimer);
    clearTimeout(this.relayTimer);
    clearTimeout(this.limitTimer);
    for (const p of this.pending) { try { p.close(); } catch { /* nada */ } }
    this.pending.clear();
    try { this.link?.close(); } catch { /* nada */ }
    try { this.peer?.destroy(); } catch { /* nada */ }
  }
}
