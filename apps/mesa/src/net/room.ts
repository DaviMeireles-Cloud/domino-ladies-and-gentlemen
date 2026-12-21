/**
 * Liga a interface à rede: anfitrião (árbitro local + PeerJS), convidado (PeerJS) ou
 * partida sozinho contra robôs (sem rede). Também cuida da sessão salva no aparelho
 * (para reconectar ao recarregar a página) e de manter a tela acesa.
 */
import { Arbiter, type ArbiterSnapshot } from './arbiter';
import { GuestNet, HostNet, peerAvailable } from './peer';
import { cleanName, parseAction, randomCode, type ClientAction, type HostMessage, type NetView, type SeatPublic } from './protocol';
import type { GameEvent } from '@domino/rules';

export interface RoomUI {
  onView(view: NetView, events: GameEvent[]): void;
  onLobby(lobby: { code: string; seat: number; seats: SeatPublic[]; isHost: boolean; online: boolean }): void;
  onError(code: string): void;
  onStatus(text: string, ok: boolean): void;
  onFatal(reason: string): void;
}

export interface Session {
  papel: 'anfitriao' | 'convidado' | 'sozinho';
  codigo: string;
  nome: string;
}

// `?perfil=x` separa o armazenamento (testes com duas abas no mesmo navegador).
const PERFIL = (() => { try { return (new URLSearchParams(location.search).get('perfil') ?? '').replace(/[^a-z0-9]/gi, '').slice(0, 12); } catch { return ''; } })();
const k = (name: string): string => (PERFIL ? `${name}:${PERFIL}` : name);
const K_SESSION = k('lg-domino-sessao');
const K_PLAYER = k('lg-domino-jogador');
const K_HOST = k('lg-domino-anfitriao');
const K_TOKEN = k('lg-domino-token');

function store(): Storage | null { try { return window.localStorage; } catch { return null; } }
export function loadSession(): Session | null {
  try { return JSON.parse(store()?.getItem(K_SESSION) ?? 'null'); } catch { return null; }
}
function saveSession(s: Session | null): void {
  try { if (s) store()?.setItem(K_SESSION, JSON.stringify(s)); else { store()?.removeItem(K_SESSION); store()?.removeItem(K_HOST); } } catch { /* sem armazenamento */ }
}
/** Identidade do aparelho: é ela que devolve o mesmo lugar na mesa ao reconectar. */
export function playerId(): string {
  try {
    let id = store()?.getItem(K_PLAYER);
    if (!id) { id = crypto.randomUUID(); store()?.setItem(K_PLAYER, id); }
    return id;
  } catch { return crypto.randomUUID(); }
}
/** Token do anfitrião no servidor de sinalização (só deste aparelho). */
function hostToken(): string {
  try {
    let t = store()?.getItem(K_TOKEN);
    if (!t) { t = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36)).join('').slice(0, 20); store()?.setItem(K_TOKEN, t); }
    return t;
  } catch { return Math.random().toString(36).slice(2); }
}
function loadHost(code: string): ArbiterSnapshot | null {
  try {
    const s = JSON.parse(store()?.getItem(K_HOST) ?? 'null') as ArbiterSnapshot | null;
    return s && s.v === 1 && s.code === code ? s : null;
  } catch { return null; }
}
let lastSave = 0;
function saveHost(snap: ArbiterSnapshot): void {
  const now = Date.now();
  if (now - lastSave < 250) { setTimeout(() => saveHost(snap), 260); return; }
  lastSave = now;
  try { store()?.setItem(K_HOST, JSON.stringify(snap)); } catch { /* cheio ou bloqueado */ }
}

// ---------------------------------------------------------------------------
// Tela acesa (Screen Wake Lock): sem isso o celular apaga e o WebRTC cai.
// ---------------------------------------------------------------------------
let wakeWanted = false;
let wake: { release(): Promise<void> } | null = null;
async function requestWake(): Promise<void> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void>; addEventListener?: (e: string, f: () => void) => void }> } };
    if (!nav.wakeLock || document.visibilityState !== 'visible') return;
    const lock = await nav.wakeLock.request('screen');
    wake = lock;
    lock.addEventListener?.('release', () => { if (wake === lock) wake = null; });
  } catch { /* navegador sem suporte ou sem permissão */ }
}
export function keepScreenOn(on: boolean): void {
  wakeWanted = on;
  if (on) void requestWake();
  else { void wake?.release().catch(() => undefined); wake = null; }
}
document.addEventListener('visibilitychange', () => {
  // O sistema solta o bloqueio quando a aba sai da frente; pede de novo ao voltar.
  if (wakeWanted && document.visibilityState === 'visible' && !wake) void requestWake();
});

// ---------------------------------------------------------------------------
// Sala
// ---------------------------------------------------------------------------
export class Room {
  arbiter: Arbiter | null = null;
  private host: HostNet | null = null;
  private guest: GuestNet | null = null;
  private connSeat = new Map<unknown, number>();
  private seatConn = new Map<number, unknown>();
  private lastActions = new Map<unknown, number[]>();
  code = '';
  role: Session['papel'] = 'sozinho';

  constructor(private ui: RoomUI, private fast = false) {}

  get isHost(): boolean { return this.role !== 'convidado'; }

  /** Cria a sala (ou recria, se a página do anfitrião foi recarregada). */
  async createHost(name: string, restoreCode?: string): Promise<void> {
    this.role = 'anfitriao';
    if (!peerAvailable()) throw new Error('sem-peerjs');
    const snap = restoreCode ? loadHost(restoreCode) : null;
    let code = restoreCode ?? randomCode();
    // Se o código já estiver em uso por outro aparelho, sorteia outro. Na restauração,
    // o ID antigo pode demorar alguns segundos para ser liberado: insiste.
    for (let attempt = 0; ; attempt++) {
      this.host = new HostNet(code, {
        onHello: (conn, id, nome) => this.hello(conn, id, nome),
        onAction: (conn, raw) => this.remoteAction(conn, raw),
        onLeave: (conn) => this.leave(conn),
        onStatus: (t, ok) => this.ui.onStatus(t, ok),
      }, hostToken());
      try {
        await this.host.open();
        break;
      } catch (e) {
        this.host.destroy();
        const busy = (e as Error).message === 'ocupado';
        if (busy && !restoreCode && attempt < 5) { code = randomCode(); continue; }
        if (busy && restoreCode && attempt < 15) { this.ui.onStatus('Recuperando a sala…', false); await new Promise((r) => setTimeout(r, 2000)); continue; }
        throw e;
      }
    }
    this.code = code;
    this.arbiter = new Arbiter({
      code, hostName: name, hostId: playerId(), fast: this.fast,
      send: (seat, msg) => this.deliver(seat, msg),
      persist: saveHost,
    }, snap ?? undefined);
    saveSession({ papel: 'anfitriao', codigo: code, nome: cleanName(name) });
    keepScreenOn(true);
    if (snap?.state) this.arbiter.resume();
    else this.pushLobby();
  }

  /** Partida só contra robôs, sem rede (funciona até sem internet). */
  createSolo(name: string): void {
    this.role = 'sozinho';
    this.code = '';
    this.arbiter = new Arbiter({ code: '', hostName: name, hostId: playerId(), fast: this.fast, send: (seat, msg) => this.deliver(seat, msg) });
    keepScreenOn(true);
    this.arbiter.start();
  }

  joinGuest(code: string, name: string): void {
    this.role = 'convidado';
    this.code = code;
    if (!peerAvailable()) { this.ui.onFatal('sem-peerjs'); return; }
    saveSession({ papel: 'convidado', codigo: code, nome: cleanName(name) });
    keepScreenOn(true);
    this.guest = new GuestNet(code, playerId(), cleanName(name), {
      onMessage: (m) => this.fromHost(m),
      onStatus: (t, ok) => this.ui.onStatus(t, ok),
      onFatal: (r) => { saveSession(null); this.ui.onFatal(r); },
    });
    this.guest.start();
  }

  start(): void { this.arbiter?.start(); }

  /** Ação do próprio jogador deste aparelho. */
  act(a: ClientAction): void {
    if (this.arbiter) this.arbiter.action(0, a);
    else this.guest?.send({ t: 'acao', acao: a });
  }

  leaveRoom(): void {
    saveSession(null);
    keepScreenOn(false);
    this.arbiter?.stop();
    this.host?.destroy();
    this.guest?.stop();
  }

  // --- anfitrião ------------------------------------------------------------
  private deliver(seat: number, msg: HostMessage): void {
    if (seat === 0) { queueMicrotask(() => this.fromHost(msg)); return; }
    const conn = this.seatConn.get(seat);
    if (conn && this.host) this.host.sendTo(conn, msg);
  }

  private hello(conn: unknown, id: string, nome: string): void {
    const a = this.arbiter;
    if (!a || !this.host) return;
    const r = a.join(id, nome);
    if ('error' in r) { this.host.sendTo(conn, { t: 'recusado', motivo: r.error }); setTimeout(() => this.host?.close(conn), 500); return; }
    const old = this.seatConn.get(r.seat);
    if (old && old !== conn) { this.connSeat.delete(old); this.host.close(old); }
    this.connSeat.set(conn, r.seat);
    this.seatConn.set(r.seat, conn);
    this.host.sendTo(conn, { t: 'bemvindo', seat: r.seat, code: this.code });
    a.syncSeat(r.seat);
    if (!a.started) this.pushLobby();
  }

  private remoteAction(conn: unknown, raw: unknown): void {
    const seat = this.connSeat.get(conn);
    if (seat === undefined || !this.arbiter) return;
    // Limite simples contra inundação: no máximo 12 ações em 3 s por conexão.
    const now = Date.now();
    const recent = (this.lastActions.get(conn) ?? []).filter((t) => now - t < 3000);
    recent.push(now);
    this.lastActions.set(conn, recent);
    if (recent.length > 12) return;
    const a = parseAction(raw);
    if (!a) return;
    if (a.tipo === 'PROXIMA_MAO' || a.tipo === 'NOVA_PARTIDA') return; // só o anfitrião
    this.arbiter.action(seat, a);
  }

  private leave(conn: unknown): void {
    const seat = this.connSeat.get(conn);
    this.connSeat.delete(conn);
    this.lastActions.delete(conn);
    if (seat === undefined) return;
    if (this.seatConn.get(seat) === conn) this.seatConn.delete(seat);
    this.arbiter?.setOnline(seat, false);
    if (!this.arbiter?.started) this.pushLobby();
  }

  private pushLobby(): void {
    const a = this.arbiter;
    if (!a) return;
    this.ui.onLobby({ code: this.code, seat: 0, seats: a.seatsPublic(), isHost: true, online: true });
  }

  // --- todos ----------------------------------------------------------------
  private fromHost(m: HostMessage): void {
    switch (m.t) {
      case 'estado': this.ui.onView(m.view, m.events); break;
      case 'sala': this.ui.onLobby({ code: m.code, seat: m.seat, seats: m.seats, isHost: this.isHost, online: true }); break;
      case 'erro': this.ui.onError(m.erro); break;
      case 'recusado': saveSession(null); this.guest?.stop(); this.ui.onFatal(m.motivo); break;
      default: break;
    }
  }
}
