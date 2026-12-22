/**
 * Árbitro da partida, rodando no aparelho do anfitrião.
 *
 * Guarda o estado completo (as 28 pedras embaralhadas e a mão de cada um), aplica as
 * regras pelo motor (@domino/rules), joga pelos robôs nos lugares vazios, cuida do
 * tempo da vez e entrega a cada jogador só a visão dele.
 */
import {
  apply,
  createMatch,
  defaultConfig,
  hasPlayable,
  isDouble,
  legalPlays,
  pips,
  playerView,
  secureSeed,
  tablePoints,
  tileId,
} from '@domino/rules';
import type { Command, GameEvent, MatchState, RulesConfig, Seat } from '@domino/rules';
import { cleanName, DEFAULT_ROOM_CONFIG, type ClientAction, type HostMessage, type NetView, type RoomConfig, type SeatKind, type SeatPublic } from './protocol';

export interface SeatInfo {
  name: string;
  kind: SeatKind | 'vago';
  playerId: string | null;
  online: boolean;
}

export interface ArbiterSnapshot {
  v: 1;
  code: string;
  seats: SeatInfo[];
  state: MatchState | null;
  config?: RoomConfig;
}

export interface ArbiterOptions {
  code: string;
  hostName: string;
  hostId: string;
  /** Entrega uma mensagem a um assento humano (o próprio anfitrião é o assento 0). */
  send: (seat: number, msg: HostMessage) => void;
  /** Chamado a cada mudança, para salvar no localStorage. */
  persist?: (snap: ArbiterSnapshot) => void;
  /** Teste automático: robôs e próxima mão sem espera. */
  fast?: boolean;
}

const BOT_NAMES = ['Helena', 'Augusto', 'Vicente'];
/** Duração da mexida e distribuição das pedras na tela (ms). */
const DEAL_MS = 2500;
/** Primeiro convidado vira o parceiro (assento 2); depois os adversários. */
const JOIN_ORDER = [2, 1, 3];
/** No modo automático, quanto esperar antes de passar pela pessoa sem jogada (para ela ver). */
const AUTO_PASS_MS = 1300;

export class Arbiter {
  state: MatchState | null = null;
  seats: SeatInfo[];
  config: RoomConfig = { ...DEFAULT_ROOM_CONFIG };
  private timers: number[] = [];
  private deadline: number | null = null;
  /** Conta as passagens de vez: o relógio de 20 s só recomeça quando ela muda. */
  private turnSerial = 0;
  private deadlineSerial = -1;
  /** Quando as pedras foram distribuídas: os aparelhos mostram a mexida antes do jogo andar. */
  private dealtAt = 0;
  private galoDecision = new Map<string, boolean>();
  private nextHandTimer: number | null = null;

  constructor(private o: ArbiterOptions, snap?: ArbiterSnapshot) {
    if (snap) {
      this.seats = snap.seats.map((s, i) => ({ ...s, online: i === 0 }));
      this.state = snap.state;
      if (snap.config) this.config = { ...snap.config };
    } else {
      this.seats = [
        { name: cleanName(o.hostName), kind: 'anfitriao', playerId: o.hostId, online: true },
        { name: '', kind: 'vago', playerId: null, online: false },
        { name: '', kind: 'vago', playerId: null, online: false },
        { name: '', kind: 'vago', playerId: null, online: false },
      ];
    }
  }

  get code(): string { return this.o.code; }
  get started(): boolean { return this.state !== null; }

  // -------------------------------------------------------------------------
  // Sala
  // -------------------------------------------------------------------------
  /** Um convidado se apresentou. Reconexão é reconhecida pelo jogadorId salvo no aparelho dele. */
  join(playerId: string, name: string): { seat: number } | { error: 'sala-cheia' | 'partida-em-andamento' } {
    const existing = this.seats.findIndex((s) => s.playerId === playerId);
    if (existing > 0) {
      this.seats[existing]!.online = true;
      this.seats[existing]!.name = cleanName(name);
      return { seat: existing };
    }
    if (existing === 0) return { error: 'sala-cheia' };
    if (this.started) return { error: 'partida-em-andamento' };
    const seat = JOIN_ORDER.find((s) => this.seats[s]!.kind === 'vago');
    if (seat === undefined) return { error: 'sala-cheia' };
    this.seats[seat] = { name: cleanName(name), kind: 'convidado', playerId, online: true };
    return { seat };
  }

  setOnline(seat: number, online: boolean): void {
    const s = this.seats[seat];
    if (!s || s.online === online || seat === 0) return;
    s.online = online;
    if (!this.started && !online) this.seats[seat] = { name: '', kind: 'vago', playerId: null, online: false };
    this.broadcastAll([]);
  }

  seatsPublic(): SeatPublic[] {
    return this.seats.map((s) => ({ name: s.name, kind: s.kind, online: s.online }));
  }

  /** Regras da partida a partir da configuração da sala. */
  private rules(): RulesConfig {
    return { ...defaultConfig, turnSeconds: this.config.tempo ? defaultConfig.turnSeconds : 0, autoScoring: this.config.auto };
  }

  /** Muda a configuração (só antes de começar). */
  setConfig(c: Partial<RoomConfig>): void {
    if (this.started) return;
    this.config = { tempo: c.tempo ?? this.config.tempo, auto: c.auto ?? this.config.auto };
    this.broadcastAll([]);
  }

  start(): void {
    if (this.started) return;
    let b = 0;
    this.seats = this.seats.map((s) => (s.kind === 'vago' ? { name: BOT_NAMES[b++] ?? 'Robô', kind: 'robo', playerId: null, online: true } : s));
    const m = createMatch(secureSeed(), this.rules());
    this.state = m.state;
    this.turnSerial++;
    this.noteDeal(m.events);
    this.schedule();
    this.broadcastAll(m.events);
  }

  newMatch(): void {
    this.clearTimers();
    const m = createMatch(secureSeed(), this.rules());
    this.state = m.state;
    this.galoDecision.clear();
    this.turnSerial++;
    this.noteDeal(m.events);
    this.schedule();
    this.broadcastAll(m.events);
  }

  /** Retoma depois que o anfitrião recarregou a página. */
  resume(): void {
    this.schedule();
    this.broadcastAll([]);
  }

  // -------------------------------------------------------------------------
  // Ações
  // -------------------------------------------------------------------------
  action(seat: number, a: ClientAction): void {
    const st = this.state;
    if (!st) { this.o.send(seat, { t: 'erro', erro: 'partida-nao-comecou' }); return; }
    const s = seat as Seat;
    let cmd: Command;
    switch (a.tipo) {
      case 'JOGAR_PECA':
        cmd = { type: 'PLAY', seat: s, tile: a.peca, arm: a.ponta && a.ponta !== 'opening' ? a.ponta : undefined, announceFourDoubles: !!a.anunciar4 };
        break;
      case 'PASSAR': cmd = { type: 'PASS', seat: s }; break;
      case 'COMPRAR':
        // Nas regras de Manaus as 28 pedras são distribuídas (4 × 7): o dorme fica vazio.
        this.o.send(seat, { t: 'erro', erro: 'sem-dorme' });
        return;
      case 'CONTAR': cmd = { type: 'CHOOSE_COUNT', seat: s, optionIndex: a.opcao }; break;
      case 'GALO': cmd = { type: 'CALL_GALO', seat: s }; break;
      case 'CINCO_CARROCAS': cmd = { type: 'CHOOSE_FIVE_DOUBLES', seat: s, choice: a.escolha }; break;
      case 'PROXIMA_MAO':
        if (seat !== 0) return;
        cmd = { type: 'START_NEXT_HAND' };
        break;
      case 'NOVA_PARTIDA':
        if (seat === 0 && st.status === 'finished') this.newMatch();
        return;
    }
    this.run(cmd, seat);
  }

  private run(cmd: Command, from: number | null): boolean {
    if (!this.state) return false;
    const res = apply(this.state, cmd);
    if (res.ok && ['PLAY', 'PASS', 'TIMEOUT', 'START_NEXT_HAND', 'CHOOSE_FIVE_DOUBLES'].includes(cmd.type)) this.turnSerial++;
    if (!res.ok) {
      if (from !== null && this.seats[from]?.kind !== 'robo' && cmd.type !== 'TIMEOUT') this.o.send(from, { t: 'erro', erro: res.error });
      return false;
    }
    this.clearTimers();
    this.state = res.state;
    // Primeiro liga o relógio, depois envia: assim cada aparelho recebe o tempo restante da vez.
    this.noteDeal(res.events);
    this.schedule();
    this.broadcastAll(res.events);
    return true;
  }

  // -------------------------------------------------------------------------
  // Visões
  // -------------------------------------------------------------------------
  viewFor(seat: number): NetView {
    const st = this.state!;
    const h = st.hand;
    const s = seat as Seat;
    const base = playerView(st, s);
    const mine = h.phase === 'playing' && st.status === 'playing' && h.turn === s;
    return {
      ...base,
      code: this.o.code,
      names: this.seats.map((x) => x.name) as NetView['names'],
      kinds: this.seats.map((x) => (x.kind === 'vago' ? 'robo' : x.kind)) as NetView['kinds'],
      online: this.seats.map((x) => x.online) as NetView['online'],
      legal: mine ? legalPlays(st, s).map((p) => ({ tile: tileId(p.tile), arm: p.arm })) : [],
      handPoints: [h.handPoints[0], h.handPoints[1]],
      finishReason: st.finishReason,
      targetScore: st.config.targetScore,
      fiveDoubles: st.config.fiveDoubles,
      doublesDealtMine: h.doublesDealt[s],
      revealed: h.phase === 'ended' ? h.hands.map((x) => x.map(tileId)) : null,
      turnMsLeft: this.deadline ? Math.max(0, this.deadline - Date.now()) : null,
      turnSerial: this.turnSerial,
      isHost: seat === 0,
    };
  }

  private noteDeal(events: GameEvent[]): void {
    if (events.some((e) => e.type === 'HAND_DEALT')) this.dealtAt = Date.now();
  }

  private broadcastAll(events: GameEvent[]): void {
    for (let seat = 0; seat < 4; seat++) {
      const s = this.seats[seat]!;
      if (s.kind === 'robo' || s.kind === 'vago' || !s.online) continue;
      if (this.state) this.o.send(seat, { t: 'estado', view: this.viewFor(seat), events });
      else this.o.send(seat, { t: 'sala', code: this.o.code, seat, seats: this.seatsPublic(), started: false, config: { ...this.config } });
    }
    this.o.persist?.(this.snapshot());
  }

  /** Reenvia tudo para um assento (quem acabou de entrar ou reconectar). */
  syncSeat(seat: number): void {
    if (this.state) this.o.send(seat, { t: 'estado', view: this.viewFor(seat), events: [] });
    this.broadcastAll([]);
  }

  snapshot(): ArbiterSnapshot {
    return { v: 1, code: this.o.code, seats: this.seats.map((s) => ({ ...s })), state: this.state, config: { ...this.config } };
  }

  // -------------------------------------------------------------------------
  // Robôs e relógio
  // -------------------------------------------------------------------------
  private later(ms: number, fn: () => void): void {
    this.timers.push(window.setTimeout(fn, this.o.fast ? Math.min(ms, 15) : ms));
  }
  private clearTimers(): void {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }
  private isBot(seat: number): boolean { return this.seats[seat]?.kind === 'robo'; }

  private schedule(): void {
    this.clearTimers();
    const st = this.state;
    if (!st) return;
    const h = st.hand;
    if (st.status !== 'playing') { this.deadline = null; return; }
    if (h.phase !== 'playing') {
      this.deadline = null;
      // A próxima mão começa sozinha (o anfitrião pode adiantar).
      if (this.nextHandTimer === null) {
        this.nextHandTimer = window.setTimeout(() => {
          this.nextHandTimer = null;
          if (this.state?.hand.phase === 'ended' && this.state.status === 'playing') this.run({ type: 'START_NEXT_HAND' }, null);
        }, this.o.fast ? 30 : 12000);
      }
      return;
    }
    if (this.nextHandTimer !== null) { clearTimeout(this.nextHandTimer); this.nextHandTimer = null; }

    const pc = h.pendingCount;
    if (pc && this.isBot(pc.seat)) {
      this.later(320, () => {
        const p = this.state?.hand.pendingCount;
        if (!p || p.seat !== pc.seat) return;
        const correct = p.options.indexOf(p.truePoints);
        const pick = Math.random() < 0.08 ? (correct + 1) % 4 : correct;
        this.run({ type: 'CHOOSE_COUNT', seat: pc.seat, optionIndex: pick }, null);
      });
    }
    const g = h.galo;
    if (g && !st.config.autoScoring && this.isBot(g.seat) && g.windowOpen && !g.called && this.botWantsGalo(g.seat)) {
      this.later(450, () => this.run({ type: 'CALL_GALO', seat: g.seat }, null));
    }

    const turn = h.turn;
    // Tempo da mexida das pedras na tela (só no começo da mão).
    const dealWait = this.o.fast ? 0 : Math.max(0, this.dealtAt + DEAL_MS - Date.now());
    if (this.isBot(turn)) this.deadline = null;
    if (this.isBot(turn)) {
      let delay = 850 + Math.random() * 650 + dealWait;
      if (pc && !this.isBot(pc.seat)) delay = 5000; // dá tempo de a pessoa contar
      this.later(delay, () => this.botPlay(turn));
    } else if (st.config.autoScoring && h.board && !hasPlayable(st, turn)) {
      // Modo automático: sem pedra que encaixa, o árbitro passa pela pessoa (sem punição).
      this.deadline = null;
      this.later(AUTO_PASS_MS + dealWait, () => this.run({ type: 'TIMEOUT', seat: turn }, null));
    } else if (st.config.turnSeconds <= 0) {
      // Partida sem relógio: espera a pessoa jogar o tempo que precisar.
      this.deadline = null;
    } else {
      // Pessoa (anfitrião ou convidado, conectado ou não): tempo da regra (20 s), depois jogada automática.
      if (this.deadline === null || this.deadlineSerial !== this.turnSerial) {
        this.deadline = Date.now() + dealWait + st.config.turnSeconds * 1000;
        this.deadlineSerial = this.turnSerial;
      }
      const ms = Math.max(0, this.deadline - Date.now());
      this.timers.push(window.setTimeout(() => this.run({ type: 'TIMEOUT', seat: turn }, null), ms));
    }
  }

  private botPlay(seat: Seat): void {
    const st = this.state!;
    const h = st.hand;
    if (h.doublesDealt[seat] >= 5 && !h.firstActionDone[seat] && !h.fiveChoiceDone[seat]) {
      this.run({ type: 'CHOOSE_FIVE_DOUBLES', seat, choice: 'points' }, null);
      return;
    }
    const plays = legalPlays(st, seat);
    if (!plays.length) { this.run({ type: 'PASS', seat }, null); return; }
    let best = plays[0]!, bestScore = -Infinity;
    for (const p of plays) {
      const r = apply(st, { type: 'PLAY', seat, tile: tileId(p.tile), arm: p.arm === 'opening' ? undefined : p.arm });
      if (!r.ok) continue;
      const pts = r.state.hand.board ? tablePoints(r.state.hand.board) : 0;
      const score = pts * 10 + pips(p.tile) + (isDouble(p.tile) ? 4 : 0) + Math.random();
      if (score > bestScore) { bestScore = score; best = p; }
    }
    const four = h.doublesDealt[seat] === 4 && !h.firstActionDone[seat] && !h.fourDoubles;
    this.run({ type: 'PLAY', seat, tile: tileId(best.tile), arm: best.arm === 'opening' ? undefined : best.arm, announceFourDoubles: four }, null);
  }

  /** O robô "desconfia" do galo quando ninguém mais tem jogo (decide uma vez por jogada). */
  private botWantsGalo(seat: Seat): boolean {
    const st = this.state!;
    const left = st.hand.hands.reduce((n, x) => n + x.length, 0);
    const k = `${st.hand.number}-${left}-${seat}`;
    if (!this.galoDecision.has(k)) {
      const others = ([0, 1, 2, 3] as Seat[]).filter((s) => s !== seat);
      this.galoDecision.set(k, others.every((s) => !hasPlayable(st, s)) && Math.random() < 0.85);
    }
    return this.galoDecision.get(k)!;
  }

  stop(): void {
    this.clearTimers();
    if (this.nextHandTimer !== null) clearTimeout(this.nextHandTimer);
  }
}
