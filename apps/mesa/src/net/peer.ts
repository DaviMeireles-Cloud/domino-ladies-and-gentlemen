/**
 * Transporte WebRTC com PeerJS (carregado pela CDN em index.html, objeto global `Peer`).
 *
 * Topologia estrela: o anfitrião registra o ID "domino-XXXX" no servidor de sinalização
 * do PeerJS; cada convidado abre UMA conexão direta com ele. Depois do aperto de mãos,
 * os dados passam direto entre os celulares (WebRTC), sem servidor nosso no meio.
 */
import { PEER_PREFIX, PROTOCOL, type GuestMessage, type HostMessage } from './protocol';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const Peer: any;
type DataConnection = any;

export function peerAvailable(): boolean {
  return typeof Peer !== 'undefined';
}

/** Opções do PeerJS. `?servidor=host:porta` aponta para um PeerServer próprio (usado nos testes). */
function peerOptions(token?: string): Record<string, unknown> {
  const q = new URLSearchParams(location.search).get('servidor');
  const base: Record<string, unknown> = { debug: 0 };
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
}

export class HostNet {
  private peer: any;
  private lastSeen = new Map<DataConnection, number>();
  private pingTimer = 0;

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

export class GuestNet {
  private peer: any = null;
  private conn: DataConnection = null;
  private lastSeen = 0;
  private watch = 0;
  private retryTimer = 0;
  private attempts = 0;
  private stopped = false;
  private everConnected = false;

  constructor(private code: string, private jogadorId: string, private nome: string, private h: GuestHandlers) {}

  start(): void {
    this.stopped = false;
    this.connect();
    this.watch = window.setInterval(() => {
      if (this.conn && this.conn.open && Date.now() - this.lastSeen > LOST_AFTER) {
        this.h.onStatus('Sem resposta do anfitrião, reconectando…', false);
        try { this.conn.close(); } catch { /* nada */ }
        this.retry();
      }
    }, 2000);
  }

  private connect(): void {
    if (this.stopped) return;
    this.h.onStatus(this.everConnected ? 'Reconectando…' : 'Conectando à sala…', false);
    const go = (): void => {
      const conn = this.peer.connect(PEER_PREFIX + this.code, { reliable: true, serialization: 'json' });
      this.conn = conn;
      conn.on('open', () => {
        this.attempts = 0;
        this.everConnected = true;
        this.lastSeen = Date.now();
        conn.send({ t: 'ola', v: PROTOCOL, jogadorId: this.jogadorId, nome: this.nome } satisfies GuestMessage);
      });
      conn.on('data', (raw: unknown) => {
        this.lastSeen = Date.now();
        const m = raw as HostMessage;
        if (!m || typeof m !== 'object') return;
        if (m.t === 'ping') { this.send({ t: 'pong', at: m.at }); return; }
        if (m.t === 'bemvindo') this.h.onStatus('Conectado', true);
        this.h.onMessage(m);
      });
      conn.on('close', () => { if (this.conn === conn) this.retry(); });
      conn.on('error', () => { if (this.conn === conn) this.retry(); });
    };
    if (this.peer && !this.peer.destroyed && this.peer.open) { go(); return; }
    try { this.peer?.destroy(); } catch { /* nada */ }
    this.peer = new Peer(peerOptions());
    this.peer.on('open', go);
    this.peer.on('disconnected', () => { try { if (!this.peer.destroyed) this.peer.reconnect(); } catch { /* nada */ } });
    this.peer.on('error', (e: any) => {
      if (e?.type === 'peer-unavailable') {
        if (!this.everConnected && this.attempts >= 2) { this.h.onFatal('sala-nao-encontrada'); this.stop(); return; }
      }
      this.retry();
    });
  }

  private retry(): void {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.attempts++;
    // Anfitrião pode estar recarregando a página: insiste por ~2 minutos.
    if (this.attempts > 45) { this.h.onFatal('anfitriao-sumiu'); this.stop(); return; }
    this.h.onStatus('Reconectando…', false);
    this.retryTimer = window.setTimeout(() => this.connect(), Math.min(1000 + this.attempts * 400, 3500));
  }

  send(m: GuestMessage): void {
    try { if (this.conn?.open) this.conn.send(m); } catch { /* reconecta sozinho */ }
  }

  get connected(): boolean { return !!this.conn?.open; }

  stop(): void {
    this.stopped = true;
    clearInterval(this.watch);
    clearTimeout(this.retryTimer);
    try { this.conn?.close(); } catch { /* nada */ }
    try { this.peer?.destroy(); } catch { /* nada */ }
  }
}
