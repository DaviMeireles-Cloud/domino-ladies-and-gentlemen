/**
 * Interface da mesa. Mecânica de referência: Dominó Manauara — mesa vista de cima,
 * jogadores no topo, mão em bandeja embaixo, tocar a pedra e depois a ponta (ou arrastar).
 *
 * Multijogador sem servidor próprio (P2P, topologia estrela):
 * - o anfitrião roda o árbitro (net/arbiter.ts) e guarda o estado completo;
 * - cada aparelho recebe só a própria visão (NetView) e envia só ações (net/protocol.ts);
 * - esta tela desenha a visão recebida, sempre com o próprio jogador embaixo.
 */
import { armEnd, parseTileId, tablePoints, tileId } from '@domino/rules';
import type { Arm, GameEvent, Tile } from '@domino/rules';
import { bounds, layoutBoard, openingRect, targetRect, type Layout, type Rect } from './layout';
import { feltNoise, paintBack, paintTile, tileImage, tileThemeId } from './tile-art';
import { applyTable, applyTiles, TABLE_THEMES, tableSwatch, tableThemeId, TILE_THEMES, tileThemeSaved } from './themes';
import { voiceSupported } from './voice';
import { cleanCode, cleanName, type ClientAction, type NetView, type RoomConfig } from './net/protocol';
import { loadSession, Room, type LobbyInfo } from './net/room';
import { playClack, playDeal, playError, playKnock, playPoints, playRooster, playShuffle, playTick, playTimerTick, playYourTurn, setSound, soundOn, unlockOnFirstTouch } from './sounds';

const $ = <T extends HTMLElement>(s: string): T => document.querySelector(s) as T;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const params = new URLSearchParams(location.search);
const fast = params.has('auto');
/** Duração da vez (vem do árbitro; 20 s pela regra atual). */
const turnMs = (): number => (view?.turnSeconds ?? 20) * 1000;

// ---------------------------------------------------------------------------
// Estado da tela
// ---------------------------------------------------------------------------
let view: NetView | null = null;
let selected: Tile | null = null;
let targets: { arm: Arm | 'opening'; rect: Rect }[] = [];
let hiddenKey: string | null = null;
let lastKey: string | null = null;
let announce4 = false;
let sheetOpen = false;
let fiveShownFor = -1;

/** Assento deste aparelho e conversões assento ↔ posição na tela (0 = embaixo, 1 = esquerda, 2 = frente, 3 = direita). */
const me = (): number => view?.seat ?? 0;
const pos = (seat: number): number => (seat - me() + 4) % 4;
const seatAt = (p: number): number => (p + me()) % 4;
const nameOf = (seat: number): string => (seat === me() ? 'Você' : view?.names[seat] || 'Jogador');
const teamName = (t: number): string => (view && t === view.team ? 'Nós' : 'Eles');

const room = new Room({
  onView: (v, events) => { queue(() => applyView(v, events)); },
  onLobby: (l) => showRoom(l),
  onError: (e) => { toast(ERR[e] ?? 'Jogada recusada pelo juiz da partida', 'bad'); },
  onStatus: (t, ok) => netStatus(t, ok),
  onFatal: (r) => showStart(FATAL[r] ?? 'A conexão com a sala caiu.'),
  onVoices: (on) => { voices = on; renderVoice(); },
  onSpeaking: (seat, talking) => markTalking(seat, talking),
}, fast);

function act(a: ClientAction): void { room.act(a); }

// ---------------------------------------------------------------------------
// Som e vibração
// ---------------------------------------------------------------------------
unlockOnFirstTouch();
const clack = (strength = 1): void => { if (strength < 0.5) playTick(); else playClack(strength); };

// ---------------------------------------------------------------------------
// Texturas e topo da mesa
// ---------------------------------------------------------------------------
document.documentElement.style.setProperty('--felt-noise', `url(${feltNoise()})`);
applyTable(tableThemeId());
applyTiles(tileThemeSaved());

const chipsEl = $('#chips');
for (const p of [1, 2, 3]) {
  const el = document.createElement('div');
  el.className = `chip pos-${p}`;
  el.dataset.pos = String(p);
  // Como na referência: etiqueta da dupla no alto, avatar, nome e a situação (jogando, segundos, última pedra).
  el.innerHTML = `
    <span class="tag">${p === 2 ? 'Parceiro' : 'Adversário'}</span>
    <div class="av"><span></span><i class="ring"></i><em class="cnt"></em><em class="mic" hidden></em></div>
    <div class="who"><b></b><small class="state"></small><span class="backs"></span></div>
    <em class="bubble" hidden></em>`;
  chipsEl.append(el);
}

// ---------------------------------------------------------------------------
// Mesa (canvas)
// ---------------------------------------------------------------------------
const board = $<HTMLCanvasElement>('#board');
const bctx = board.getContext('2d')!;
const fly = $<HTMLCanvasElement>('#fly');
const fctx = fly.getContext('2d')!;
let DPR = Math.min(devicePixelRatio || 1, 2);
let cw = 0, ch = 0, HX = 7, HY = 8;
let viewport = { s: 24, ox: 0, oy: 0 };
let layout: Layout | null = null;

function sizeCanvases(): void {
  DPR = Math.min(devicePixelRatio || 1, 2);
  const r = board.getBoundingClientRect();
  cw = r.width;
  ch = r.height;
  board.width = Math.round(cw * DPR);
  board.height = Math.round(ch * DPR);
  fly.width = Math.round(innerWidth * DPR);
  fly.height = Math.round(innerHeight * DPR);
  const u0 = Math.max(18, Math.min(30, cw / 15));
  HX = Math.max(5, cw / u0 / 2 - 0.6);
  HY = Math.max(5, ch / u0 / 2 - 0.6);
  drawBoard();
}

function computeView(rects: Rect[]): void {
  const pad = 14;
  const u0 = Math.max(18, Math.min(30, cw / 15));
  if (!rects.length) { viewport = { s: u0, ox: cw / 2, oy: ch / 2 }; return; }
  const b = bounds(rects);
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const s = Math.min(u0 * 1.35, (cw - pad * 2) / bw, (ch - pad * 2) / bh);
  viewport = { s, ox: cw / 2 - ((b.x0 + b.x1) / 2) * s, oy: ch / 2 - ((b.y0 + b.y1) / 2) * s };
}

function toPx(r: Rect): { x: number; y: number; w: number; h: number } {
  // Pedras encostadas, como na mesa de verdade: a borda bege de cada uma faz a separação.
  const gap = 0;
  return {
    x: viewport.ox + (r.cx - r.w / 2) * viewport.s + gap,
    y: viewport.oy + (r.cy - r.h / 2) * viewport.s + gap,
    w: r.w * viewport.s - gap * 2,
    h: r.h * viewport.s - gap * 2,
  };
}

function refreshLayout(): void {
  const b = view?.hand.board ?? null;
  layout = b ? layoutBoard(b, HX, HY) : null;
  const all = [...(layout?.rects ?? []), ...targets.map((t) => t.rect)];
  computeView(all.length ? all : [openingRect({ a: 6, b: 6 })]);
}

function drawBoard(): void {
  refreshLayout();
  bctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  bctx.clearRect(0, 0, cw, ch);
  for (const r of layout?.rects ?? []) {
    if (r.key === hiddenKey) continue;
    const p = toPx(r);
    if (r.key === lastKey) {
      bctx.save();
      bctx.shadowColor = 'rgba(226,190,120,.95)';
      bctx.shadowBlur = viewport.s * 0.6;
      bctx.fillStyle = 'rgba(226,190,120,.55)';
      bctx.beginPath();
      bctx.roundRect(p.x - 2, p.y - 2, p.w + 4, p.h + 4, viewport.s * 0.2);
      bctx.fill();
      bctx.restore();
    }
    const { img, pad } = tileImage(r.v1, r.v2, p.w * DPR, p.h * DPR);
    bctx.drawImage(img, p.x - pad / DPR, p.y - pad / DPR, img.width / DPR, img.height / DPR);
  }
  for (const t of targets) {
    const p = toPx(t.rect);
    bctx.save();
    // Traço fino contínuo (sem pontilhado) e o texto no mesmo sentido da pedra, dentro da área.
    bctx.fillStyle = 'rgba(226,190,120,.14)';
    bctx.strokeStyle = 'rgba(240,212,154,.95)';
    bctx.lineWidth = 1;
    bctx.beginPath();
    bctx.roundRect(p.x + 0.5, p.y + 0.5, p.w - 1, p.h - 1, viewport.s * 0.14);
    bctx.fill();
    bctx.stroke();
    const vertical = p.h > p.w;
    const room = vertical ? p.h : p.w;
    bctx.fillStyle = '#f3dca6';
    bctx.font = `600 ${Math.max(9, Math.min(13, viewport.s * 0.4, room / 4.2))}px Inter, system-ui, sans-serif`;
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.translate(p.x + p.w / 2, p.y + p.h / 2);
    if (vertical) bctx.rotate(-Math.PI / 2);
    bctx.fillText('ponta', 0, 0);
    bctx.restore();
  }
  if (view && !view.hand.board && !targets.length && view.hand.phase === 'playing' && !shuffling) {
    bctx.fillStyle = 'rgba(244,234,216,.55)';
    bctx.font = '500 14px Inter, system-ui, sans-serif';
    bctx.textAlign = 'center';
    const req = view.hand.requirement;
    const who = view.hand.turn === me() ? 'Você sai' : `${nameOf(view.hand.turn)} sai`;
    bctx.fillText(req === 'double-six' ? `${who} com a carroça de sena` : req === 'any-double' ? `${who} com uma carroça` : `${who} com qualquer pedra`, cw / 2, ch / 2);
  }
}

// ---------------------------------------------------------------------------
// Placar, jogadores, mão, botões
// ---------------------------------------------------------------------------
const tray = $('#tray');
const statusEl = $('#status');
const passBtn = $<HTMLButtonElement>('#passBtn');
const galoBtn = $<HTMLButtonElement>('#galoBtn');
const fourBtn = $<HTMLButtonElement>('#fourBtn');
const countBox = $('#countBox');

function isMyTurn(): boolean {
  return !!view && view.status === 'playing' && view.hand.phase === 'playing' && view.hand.turn === me() && !sheetOpen;
}

function tileSize(): { w: number; h: number } {
  const avail = tray.clientWidth - 16;
  const w = Math.min(54, Math.floor((avail - 6 * 7) / 7));
  return { w, h: w * 2 };
}

/** Ordem das pedras na mão escolhida pelo jogador (arrastando para o lado). */
let handOrder: string[] = [];
let dealing = false;

function orderedHand(): Tile[] {
  const ids = view?.myTiles ?? [];
  const kept = handOrder.filter((id) => ids.includes(id));
  const added = ids.filter((id) => !kept.includes(id));
  handOrder = [...kept, ...added];
  return handOrder.map(parseTileId).filter((t): t is Tile => !!t);
}

let pressing = false;
let trayPending = false;

function renderTray(): void {
  // Não redesenha no meio de um toque ou arraste (era o que dava a "travadinha" ao segurar).
  if (sorting || pressing) { trayPending = true; return; }
  trayPending = false;
  const hand = orderedHand();
  const { w, h } = tileSize();
  tray.replaceChildren();
  hand.forEach((t, i) => {
    const id = tileId(t);
    const b = document.createElement('button');
    b.className = 'tile';
    b.dataset.id = id;
    b.setAttribute('aria-label', `Pedra ${t.a} e ${t.b}`);
    if (selected && tileId(selected) === id) b.classList.add('sel');
    if (dealing && !reduced) { b.classList.add('deal'); b.style.animationDelay = `${i * 70}ms`; }
    const c = document.createElement('canvas');
    c.width = Math.round(w * DPR);
    c.height = Math.round(h * DPR);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    paintTile(c.getContext('2d')!, 0, 0, c.width, c.height, t.a, t.b);
    b.append(c);
    attachTileInput(b, t);
    tray.append(b);
  });
}

function renderChips(): void {
  if (!view) return;
  for (const el of chipsEl.querySelectorAll<HTMLElement>('.chip')) {
    const p = Number(el.dataset.pos);
    const seat = seatAt(p);
    const n = view.hand.tilesLeft[seat] ?? 0;
    const name = view.names[seat] || 'Jogador';
    const robot = view.kinds[seat] === 'robo';
    const off = !view.online[seat] && !robot;
    el.querySelector('.av span')!.textContent = name.charAt(0).toUpperCase();
    el.querySelector('.who b')!.textContent = name;
    const playing = view.hand.phase === 'playing' && view.hand.turn === seat && view.status === 'playing';
    el.dataset.state = off ? 'fora do ar' : playing ? 'jogando' : n === 1 && view.hand.phase === 'playing' ? 'Última pedra' : robot ? 'robô' : '';
    el.querySelector('.state')!.textContent = el.dataset.state;
    el.querySelector('.backs')!.innerHTML = '<i></i>'.repeat(n);
    const cnt = el.querySelector<HTMLElement>('.cnt')!;
    cnt.textContent = String(n);
    el.setAttribute('aria-label', `${name}: ${n} ${n === 1 ? 'pedra' : 'pedras'}`);
    el.classList.toggle('off', off);
    el.classList.toggle('last', n === 1 && view.hand.phase === 'playing');
    el.classList.toggle('turn', playing);
  }
}

/** Fim da vez atual (relógio deste aparelho), a partir do tempo restante enviado pelo árbitro. */
let turnEndsAt: number | null = null;
let turnKey = '';

function restartClock(): void {
  for (const r of document.querySelectorAll<HTMLElement>('.ring.run, #timer.run')) r.classList.remove('run');
  if (!view || view.status !== 'playing' || view.hand.phase !== 'playing') { turnEndsAt = null; updateClock(); return; }
  const turn = view.hand.turn;
  const total = turnMs();
  const key = `${view.turnSerial}`;
  if (key !== turnKey) {
    turnKey = key;
    lastTick = -1;
    if (turn === me() && !sheetOpen) playYourTurn();
  }
  // Partida sem relógio (ou vez sem tempo correndo): só o aviso "Sua vez", sem contagem.
  if (total <= 0 || view.turnMsLeft === null) { turnEndsAt = null; updateClock(); return; }
  const left = view.turnMsLeft;
  turnEndsAt = Date.now() + Math.min(total, left);
  const el = turn === me() ? $('#timer') : chipsEl.querySelector<HTMLElement>(`.pos-${pos(turn)} .ring`);
  if (!el) return;
  el.style.animationDuration = `${total}ms`;
  el.style.animationDelay = `${-(total - Math.min(total, left))}ms`;
  void el.offsetWidth;
  el.classList.add('run');
  updateClock();
}

/** Segundos restantes visíveis: "Sua vez de jogar! 18 s" e "jogando · 14 s" no jogador da vez. */
let lastTick = -1;
function updateClock(): void {
  const pill = $('#turnPill');
  if (!view || view.hand.phase !== 'playing' || view.status !== 'playing' || shuffling) {
    pill.hidden = true;
    return;
  }
  if (turnEndsAt === null) {
    // Sem relógio: pílula sem os segundos; no jogador da vez, só "jogando".
    const mine = view.hand.turn === me();
    pill.hidden = !mine;
    pill.querySelector('b')!.textContent = view.hand.board ? 'Sua vez de jogar!' : 'Sua saída!';
    pill.querySelector<HTMLElement>('.secs')!.hidden = true;
    pill.classList.remove('hurry');
    pill.classList.add('notime');
    return;
  }
  pill.classList.remove('notime');
  pill.querySelector<HTMLElement>('.secs')!.hidden = false;
  const secs = Math.max(0, Math.ceil((turnEndsAt - Date.now()) / 1000));
  const turn = view.hand.turn;
  const human = view.kinds[turn] !== 'robo';
  if (turn === me()) {
    pill.hidden = false;
    // Tela estreita com Passei e Galo: texto curto para os segundos ficarem sempre à vista.
    const narrow = innerWidth < 400 && !view.autoScoring;
    pill.querySelector('b')!.textContent = view.hand.board ? (narrow ? 'Sua vez!' : 'Sua vez de jogar!') : 'Sua saída!';
    pill.querySelector('.secs')!.textContent = `${secs} s`;
    pill.classList.toggle('hurry', secs <= 5);
    if (secs <= 5 && secs > 0 && secs !== lastTick) { lastTick = secs; playTimerTick(); }
  } else {
    pill.hidden = true;
    const chip = chipsEl.querySelector<HTMLElement>(`.pos-${pos(turn)} .state`);
    if (chip) chip.textContent = human ? `jogando · ${secs} s` : 'jogando';
  }
}
setInterval(updateClock, 250);

function renderBar(): void {
  if (!view) return;
  const h = view.hand;
  const mine = isMyTurn();
  $('#s0').textContent = String(view.scores[view.team]);
  $('#s1').textContent = String(view.scores[1 - view.team]);
  $('#p0').style.width = `${Math.min(100, (view.scores[view.team] / view.targetScore) * 100)}%`;
  $('#p1').style.width = `${Math.min(100, (view.scores[1 - view.team] / view.targetScore) * 100)}%`;
  $('#handLabel').textContent = `${view.code ? `Sala ${view.code} · ` : ''}Mão ${h.number} · até ${view.targetScore}`;
  document.body.classList.toggle('my-turn', mine);
  document.body.classList.toggle('auto', view.autoScoring);
  $('#meInitial').textContent = (view.names[me()] || 'V').charAt(0).toUpperCase();
  if (!statusEl.classList.contains('msg')) statusEl.textContent = view.status === 'finished'
    ? 'Partida encerrada'
    : h.phase === 'ended'
      ? 'Fim da mão'
      : mine
        ? (selected ? 'Toque na ponta onde quer jogar' : 'Escolha uma pedra')
        : `Vez de ${nameOf(h.turn)}`;
  passBtn.disabled = !mine || !h.board;
  galoBtn.disabled = h.phase !== 'playing' || view.status !== 'playing';
  fourBtn.hidden = !view.canAnnounceFourDoubles;
  if (!view.canAnnounceFourDoubles) announce4 = false;
  fourBtn.setAttribute('aria-pressed', String(announce4));

  const opts = view.countOptions;
  if (opts) {
    const btns = countBox.querySelector('.opts')!;
    if (countBox.dataset.v !== `${h.number}-${view.version}`) {
      countBox.dataset.v = `${h.number}-${view.version}`;
      btns.replaceChildren(...opts.map((v, i) => {
        const b = document.createElement('button');
        b.textContent = v === 0 ? 'Sem pontos' : String(v);
        if (v === 0) b.className = 'zero';
        b.addEventListener('click', () => { countBox.hidden = true; act({ tipo: 'CONTAR', opcao: i }); });
        return b;
      }));
    }
    countBox.hidden = false;
  } else {
    countBox.hidden = true;
  }
}

function renderAll(): void {
  renderVoice();
  renderChips();
  renderBar();
  renderTray();
  drawBoard();
  restartClock();
}

// ---------------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------------
/**
 * Avisos curtos aparecem na linha de status, abaixo da mesa (como "Fulano jogou 0|2" na
 * mesa de referência), para nunca cobrir as pedras.
 */
let msgTimer = 0;
function toast(text: string, kind: 'gold' | 'plain' | 'bad' = 'plain'): void {
  if (kind === 'bad') playError();
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
  statusEl.classList.add('msg');
  clearTimeout(msgTimer);
  msgTimer = window.setTimeout(() => {
    statusEl.classList.remove('msg');
    delete statusEl.dataset.kind;
    renderBar();
  }, fast ? 300 : 2600);
}

function bubble(seat: number, text: string): void {
  if (seat === me()) { toast(text); return; }
  const el = chipsEl.querySelector<HTMLElement>(`.pos-${pos(seat)} .bubble`)!;
  el.textContent = text;
  el.hidden = false;
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
  clearTimeout(Number(el.dataset.t));
  el.dataset.t = String(setTimeout(() => { el.hidden = true; }, fast ? 300 : 1600));
}

function bump(team: number): void {
  const el = $(view && team === view.team ? '#s0' : '#s1');
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

/** Mostra "+15" ao lado do placar da dupla que marcou (soma o que chega junto). */
function gain(team: number, points: number): void {
  if (!view || points <= 0) return;
  const el = $(team === view.team ? '#g0' : '#g1');
  const now = Date.now();
  const recent = Number(el.dataset.at ?? 0) > now - 400;
  if (!recent) playPoints(points >= 50);
  const total = (recent ? Number(el.dataset.v ?? 0) : 0) + points;
  el.dataset.v = String(total);
  el.dataset.at = String(now);
  el.textContent = `+${total}`;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
}

let netTimer = 0;
function netStatus(text: string, ok: boolean): void {
  const el = $('#net');
  el.textContent = text;
  el.classList.toggle('ok', ok);
  el.hidden = false;
  const lb = $('#lb-status');
  if (lb) lb.textContent = text;
  clearTimeout(netTimer);
  if (ok) netTimer = window.setTimeout(() => { el.hidden = true; }, 1500);
}

// ---------------------------------------------------------------------------
// Animação da pedra indo para a mesa
// ---------------------------------------------------------------------------
async function flyTile(seat: number, rect: Rect, from: DOMRect | null): Promise<void> {
  const dest = toPx(rect);
  const br = board.getBoundingClientRect();
  const dx = br.left + dest.x, dy = br.top + dest.y;
  const horiz = rect.w > rect.h;
  let sx: number, sy: number, sw: number, sh: number, rot0: number;
  if (from) {
    sw = from.width; sh = from.height; sx = from.left; sy = from.top;
    rot0 = horiz ? -Math.PI / 2 : 0;
  } else {
    const chip = chipsEl.querySelector(`.pos-${pos(seat)} .av`)?.getBoundingClientRect() ?? br;
    sw = dest.w * 0.6; sh = dest.h * 0.6;
    sx = chip.left + chip.width / 2 - sw / 2; sy = chip.top + chip.height / 2 - sh / 2;
    rot0 = -0.5;
  }
  if (horiz && from) { [sw, sh] = [sh, sw]; sx += (from.width - sw) / 2; sy += (from.height - sh) / 2; }
  const { img, pad } = tileImage(rect.v1, rect.v2, dest.w * DPR, dest.h * DPR);
  const dur = reduced || fast ? 1 : 380;
  const t0 = performance.now();
  await new Promise<void>((done) => {
    const frame = (now: number): void => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      const x = sx + (dx - sx) * e, y = sy + (dy - sy) * e;
      const w = sw + (dest.w - sw) * e, h = sh + (dest.h - sh) * e;
      const lift = 1 + Math.sin(Math.PI * e) * 0.12;
      fctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      fctx.clearRect(0, 0, innerWidth, innerHeight);
      fctx.translate(x + w / 2, y + h / 2);
      fctx.rotate(rot0 * (1 - e));
      fctx.scale((w / dest.w) * lift, (h / dest.h) * lift);
      fctx.drawImage(img, -dest.w / 2 - pad / DPR, -dest.h / 2 - pad / DPR, img.width / DPR, img.height / DPR);
      if (k < 1) requestAnimationFrame(frame);
      else { fctx.setTransform(1, 0, 0, 1, 0, 0); fctx.clearRect(0, 0, fly.width, fly.height); done(); }
    };
    requestAnimationFrame(frame);
  });
}

/**
 * Mexida no começo de cada mão (como na mesa de verdade): as 28 pedras viradas para baixo
 * se misturam no meio da mesa e depois vão para cada jogador.
 */
let shuffling = false;
async function shuffleAndDeal(): Promise<void> {
  shuffling = true;
  updateClock();
  drawBoard();
  const br = board.getBoundingClientRect();
  const cx = br.left + br.width / 2, cy = br.top + br.height / 2;
  const tw = Math.max(16, Math.min(26, br.width / 15)), th = tw * 2;
  const back = document.createElement('canvas');
  back.width = Math.round(tw * DPR);
  back.height = Math.round(th * DPR);
  paintBack(back.getContext('2d')!, 0, 0, back.width, back.height);
  const R = Math.min(br.width, br.height) * 0.28;
  const tiles = Array.from({ length: 28 }, (_, i) => ({
    a0: Math.random() * Math.PI * 2,
    r0: R * (0.25 + Math.random() * 0.75),
    w: (Math.random() < 0.5 ? -1 : 1) * (1.6 + Math.random() * 2.2),
    rot0: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 6,
    seat: i % 4,
  }));
  // Destino de cada pedra: o cartão de cada jogador e a sua bandeja.
  const dest = [0, 1, 2, 3].map((seat) => {
    if (seat === me()) { const r = tray.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    const r = chipsEl.querySelector(`.pos-${pos(seat)} .av`)?.getBoundingClientRect() ?? br;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const MIX = 1500, DEAL = 750;
  toast('Embaralhando as pedras…');
  playShuffle(MIX / 1000);
  const t0 = performance.now();
  await new Promise<void>((done) => {
    const frame = (now: number): void => {
      const t = now - t0;
      fctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      fctx.clearRect(0, 0, innerWidth, innerHeight);
      tiles.forEach((p, i) => {
        let x: number, y: number, rot: number, sc = 1;
        const k = Math.min(1, t / MIX);
        const ang = p.a0 + p.w * k * 2.4;
        const rr = p.r0 * (0.7 + 0.3 * Math.sin(k * 9 + i));
        const mx = cx + Math.cos(ang) * rr, my = cy + Math.sin(ang) * rr * 0.8;
        rot = p.rot0 + p.spin * k;
        if (t <= MIX) { x = mx; y = my; }
        else {
          // Distribuição: cada pedra voa para o seu jogador, com um pequeno atraso entre elas.
          const d = dest[p.seat]!;
          const kk = Math.max(0, Math.min(1, (t - MIX - (i % 7) * 40) / (DEAL - 7 * 40)));
          const e = 1 - Math.pow(1 - kk, 3);
          x = mx + (d.x - mx) * e; y = my + (d.y - my) * e;
          rot = rot * (1 - e);
          sc = 1 - 0.45 * e;
        }
        fctx.save();
        fctx.translate(x, y);
        fctx.rotate(rot);
        fctx.scale(sc, sc);
        fctx.drawImage(back, -tw / 2, -th / 2, tw, th);
        fctx.restore();
      });
      if (t < MIX + DEAL) requestAnimationFrame(frame);
      else { fctx.setTransform(1, 0, 0, 1, 0, 0); fctx.clearRect(0, 0, fly.width, fly.height); done(); }
    };
    requestAnimationFrame(frame);
  });
  shuffling = false;
  toast('Distribuindo as pedras…');
}

// ---------------------------------------------------------------------------
// Estado recebido do árbitro → animações → tela
// ---------------------------------------------------------------------------
let chain: Promise<void> = Promise.resolve();
function queue(fn: () => Promise<void>): void {
  chain = chain.then(fn).catch((e) => { console.error(e); });
}

let pendingFrom: DOMRect | null = null;
let firstView = true;

async function applyView(next: NetView, events: GameEvent[]): Promise<void> {
  const prevBoard = view?.hand.board ?? null;
  view = next;
  if (firstView) {
    firstView = false;
    hideLobby();
    sizeCanvases();
    renderAll();
    if (next.hand.number === 1 && !next.hand.board) toast(next.hand.starter === me() ? 'Você tem a carroça de sena: é sua saída' : `${nameOf(next.hand.starter)} sai com a carroça de sena`);
  }
  await playEvents(events, prevBoard);
  if (!sheetOpen) renderAll();
  else { renderChips(); renderBar(); }
  if (view.canChooseFiveDoubles && fiveShownFor !== view.hand.number && !sheetOpen) { fiveShownFor = view.hand.number; showFive(); }
  if (view.status === 'finished' && !sheetOpen && !events.some((e) => e.type === 'MATCH_FINISHED')) showFinal();
  autoAct();
}

async function playEvents(events: GameEvent[], prevBoard: NetView['hand']['board']): Promise<void> {
  for (const ev of events) {
    switch (ev.type) {
      case 'HAND_DEALT':
        if (sheetOpen) closeSheet();
        selected = null; targets = []; lastKey = null; announce4 = false;
        handOrder = [];
        handLog = [{}, {}];
        renderChips();
        renderBar();
        drawBoard();
        tray.replaceChildren();
        if (!fast && !reduced) await shuffleAndDeal();
        dealing = true;
        renderAll();
        dealing = false;
        playDeal();
        if (ev.hand > 1) toast(`Mão ${ev.hand}: ${ev.starter === me() ? 'você sai' : `${nameOf(ev.starter)} sai`}`);
        break;
      case 'TILE_PLAYED': {
        selected = null; targets = [];
        const b = view?.hand.board ?? prevBoard;
        if (!b) break;
        const lay = layoutBoard(b, HX, HY);
        const key = ev.arm === 'opening' ? 'opening' : `${ev.arm}-${b.arms[ev.arm].length - 1}`;
        const rect = lay.rects.find((r) => r.key === key);
        let from: DOMRect | null = null;
        if (ev.seat === me()) {
          const btn = tray.querySelector<HTMLElement>(`[data-id="${ev.tile}"]`);
          from = pendingFrom ?? btn?.getBoundingClientRect() ?? null;
          if (btn) btn.style.visibility = 'hidden';
        }
        pendingFrom = null;
        hiddenKey = key;
        lastKey = key;
        renderChips();
        drawBoard();
        if (rect) await flyTile(ev.seat, rect, from);
        hiddenKey = null;
        drawBoard();
        clack(1);
        if (ev.auto && ev.seat === me()) toast('Tempo esgotado: jogada automática', 'bad');
        else if (ev.seat !== me()) toast(`${nameOf(ev.seat)} jogou ${ev.tile.replace('-', '|')}`);
        break;
      }
      case 'PASSED':
        playKnock();
        bubble(ev.seat, ev.seat === me()
          ? (ev.auto ? (view?.autoScoring ? 'Sem pedra que encaixe: você passou' : 'Tempo esgotado: você passou') : 'Você passou')
          : 'Passo');
        break;
      case 'PASS_POINTS':
        break; // os pontos aparecem como "+20" ao lado do placar
      case 'ILLEGAL_PASS':
        toast(`${ev.seat === me() ? 'Você passou' : `${nameOf(ev.seat)} passou`} com pedra na mão: partida perdida`, 'bad');
        break;
      case 'COUNT_CHOSEN':
        if (ev.auto) { if (ev.seat !== me() && ev.truePoints) bubble(ev.seat, `+${ev.truePoints}`); break; }
        // Acertou: só o "+15" ao lado do placar (e no jogador, como na referência). Errou: avisa qual era a conta.
        if (ev.seat === me() && !ev.correct) toast(`Conta errada: era ${ev.truePoints || 'sem pontos'}`, 'bad');
        else if (ev.seat !== me() && ev.correct && ev.truePoints) bubble(ev.seat, `+${ev.truePoints}`);
        break;
      case 'COUNT_EXPIRED':
        if (ev.seat === me() && ev.lostPoints) toast(`Não marcou a tempo: perdeu ${ev.lostPoints}`, 'bad');
        break;
      case 'GALO_CALLED':
        playRooster();
        bubble(ev.seat, 'Galo!');
        break;
      case 'GALO_RESOLVED':
        if (ev.happened && view?.autoScoring) { playRooster(); bubble(ev.seat, 'Galo!'); }
        else if (ev.happened && !ev.called) toast('Deu galo e ninguém cantou', 'bad');
        else if (!ev.happened) toast('Galo cantado sem acontecer', 'bad');
        break;
      case 'GALO_FALSE_CALL':
        toast('Galo cantado sem ter galo', 'bad');
        break;
      case 'FOUR_DOUBLES_ANNOUNCED':
        bubble(ev.seat, '4 carroças!');
        break;
      case 'FOUR_DOUBLES_COMPLETED':
        break;
      case 'FIVE_DOUBLES_CHOICE':
        if (ev.choice === 'reshuffle') toast('Carroças demais: pedras embaralhadas de novo');
        break;
      case 'OPENING_WITHOUT_DOUBLE':
        toast(`${ev.seat === me() ? 'Você está' : `${nameOf(ev.seat)} está`} sem carroça para sair`);
        break;
      case 'POINTS': {
        bump(ev.to);
        gain(ev.to, ev.points);
        const cat = CATEGORY[ev.reason] ?? 'Outros';
        const log = handLog[ev.to]!;
        log[cat] = (log[cat] ?? 0) + ev.points;
        break;
      }
      case 'DOMINO':
      case 'BLOCKED':
        await sleep(fast ? 10 : 900);
        showHandSummary(ev);
        break;
      case 'MATCH_FINISHED':
        await sleep(fast ? 10 : 700);
        showFinal();
        break;
      default:
        break;
    }
  }
}

/** Pontos de cada dupla nesta mão, por tipo (para o resumo do fim da mão). */
let handLog: Record<string, number>[] = [{}, {}];
const CATEGORY: Record<string, string> = {
  'pontos da mesa': 'Pontas',
  'passe simples': 'Passes',
  garagem: 'Garagem',
  'batida de carroça': 'Batida de carroça',
  galo: 'Galo',
  'galo não cantado': 'Galo',
  'galo cantado sem acontecer': 'Galo',
  'galo sem ter dado galo': 'Galo',
  'contagem errada': 'Conta errada',
  '4 carroças': 'Carroças',
  '5 carroças': 'Carroças',
  'saída sem carroça': 'Saída',
  'jogo fechado': 'Jogo fechado',
};

const ERR: Record<string, string> = {
  'tile-does-not-fit': 'Essa pedra não encaixa nas pontas',
  'opening-requirement': 'A saída precisa ser com a carroça pedida',
  'galo-already-called': 'Você já cantou o galo',
  'no-count-pending': 'A contagem já passou',
  'not-your-turn': 'Ainda não é a sua vez',
  'sem-dorme': 'Nas regras de Manaus não tem dorme: as 28 pedras já estão nas mãos',
  'partida-nao-comecou': 'A partida ainda não começou',
  'galo-automatico': 'Nesta sala o galo é marcado automaticamente',
  'has-playable': 'Você tem pedra que encaixa',
};

const FATAL: Record<string, string> = {
  'sala-nao-encontrada': 'Não achei essa sala. Confira o código com quem criou.',
  'sala-cheia': 'Essa sala já está cheia.',
  'partida-em-andamento': 'Essa partida já começou sem você.',
  'anfitriao-sumiu': 'O anfitrião saiu ou ficou sem internet.',
  'sem-conexao': 'Não consegui ligar ao aparelho de quem criou a sala. Confira se os dois estão com internet e se a tela de quem criou está aberta, e tente de novo.',
  versao: 'Essa sala usa outra versão do jogo. Atualize a página.',
  'sem-peerjs': 'Não deu para conectar entre celulares por aqui. Abra pelo endereço do site ou jogue sozinho contra robôs.',
};

const VOICE_ERR: Record<string, string> = {
  NotAllowedError: 'O microfone foi bloqueado. Libere o microfone para este site nas configurações do navegador.',
  NotFoundError: 'Não achei microfone neste aparelho.',
  'sem-microfone': 'Este navegador não deixa usar o microfone aqui.',
};

// ---------------------------------------------------------------------------
// Toque e arraste
// ---------------------------------------------------------------------------
function computeTargets(t: Tile): void {
  const id = tileId(t);
  const b = view?.hand.board ?? null;
  const plays = (view?.legal ?? []).filter((p) => p.tile === id);
  targets = plays.map((p) => {
    if (p.arm === 'opening' || !b) return { arm: 'opening' as const, rect: openingRect(t) };
    return { arm: p.arm, rect: targetRect(layoutBoard(b, HX, HY), p.arm, armEnd(b, p.arm), t) };
  });
}

function selectTile(t: Tile | null): boolean {
  if (!t) { selected = null; targets = []; renderBar(); markSel(); drawBoard(); return false; }
  computeTargets(t);
  if (!targets.length) {
    selected = null;
    const btn = tray.querySelector<HTMLElement>(`[data-id="${tileId(t)}"]`);
    btn?.classList.remove('shake');
    void btn?.offsetWidth;
    btn?.classList.add('shake');
    toast(view?.hand.board ? 'Essa pedra não encaixa nas pontas' : 'A saída precisa ser com a carroça pedida', 'bad');
    markSel();
    drawBoard();
    renderBar();
    return false;
  }
  selected = t;
  clack(0.12);
  markSel();
  renderBar();
  drawBoard();
  return true;
}

function markSel(): void {
  for (const b of tray.querySelectorAll<HTMLElement>('.tile')) b.classList.toggle('sel', !!selected && b.dataset.id === tileId(selected));
}

function playSelected(arm: Arm | 'opening', from: DOMRect | null): void {
  if (!selected) return;
  pendingFrom = from;
  act({ tipo: 'JOGAR_PECA', peca: tileId(selected), ponta: arm, anunciar4: announce4 });
}

function targetAt(clientX: number, clientY: number): (typeof targets)[number] | null {
  const br = board.getBoundingClientRect();
  const x = clientX - br.left, y = clientY - br.top;
  let best: (typeof targets)[number] | null = null, bestD = Infinity;
  for (const t of targets) {
    const p = toPx(t.rect);
    const slop = Math.max(14, (44 - Math.min(p.w, p.h)) / 2);
    if (x >= p.x - slop && x <= p.x + p.w + slop && y >= p.y - slop && y <= p.y + p.h + slop) {
      const d = Math.hypot(x - (p.x + p.w / 2), y - (p.y + p.h / 2));
      if (d < bestD) { bestD = d; best = t; }
    }
  }
  return best;
}

board.addEventListener('click', (e) => {
  if (!isMyTurn() || !selected) return;
  const t = targetAt(e.clientX, e.clientY);
  if (t) {
    const btn = tray.querySelector<HTMLElement>(`[data-id="${tileId(selected)}"]`);
    playSelected(t.arm, btn?.getBoundingClientRect() ?? null);
  }
});

let sorting = false;

/** Move a pedra dentro da mão com animação suave (as outras abrem espaço). */
function moveInTray(btn: HTMLElement, clientX: number): void {
  // Mede pelo lugar de cada pedra no layout (offsetLeft), que ignora as animações em andamento.
  const others = [...tray.querySelectorAll<HTMLElement>('.tile')].filter((x) => x !== btn);
  const parent = (btn.offsetParent as HTMLElement | null) ?? tray;
  const x = clientX - parent.getBoundingClientRect().left;
  let index = others.length;
  for (let i = 0; i < others.length; i++) {
    const o = others[i]!;
    if (x < o.offsetLeft + o.offsetWidth / 2) { index = i; break; }
  }
  // A pedra já está antes de others[index]: nada muda.
  if ([...tray.children].indexOf(btn) === index) return;
  const before = new Map(others.map((o) => [o, o.offsetLeft]));
  tray.insertBefore(btn, others[index] ?? null);
  for (const o of others) {
    const dx = before.get(o)! - o.offsetLeft;
    if (!dx) continue;
    o.animate([{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }], { duration: reduced ? 1 : 160, easing: 'ease-out' });
  }
}

function attachTileInput(btn: HTMLButtonElement, t: Tile): void {
  let start: { x: number; y: number; id: number } | null = null;
  let ghost: HTMLCanvasElement | null = null;
  let mode: 'sort' | 'play' | null = null;

  const makeGhost = (): HTMLCanvasElement => {
    const src = btn.querySelector('canvas')!;
    const g = document.createElement('canvas');
    g.className = 'ghost';
    g.width = src.width;
    g.height = src.height;
    g.getContext('2d')!.drawImage(src, 0, 0);
    g.style.width = src.style.width;
    g.style.height = src.style.height;
    document.body.append(g);
    return g;
  };
  const place = (e: PointerEvent): void => {
    if (!ghost) return;
    const tilt = mode === 'sort' ? -7 : -4;
    ghost.style.transform = `translate(${e.clientX - ghost.offsetWidth / 2}px, ${e.clientY - ghost.offsetHeight * 0.75}px) rotate(${tilt}deg) scale(1.12)`;
  };

  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  btn.addEventListener('pointerdown', (e) => {
    if (!view || sheetOpen) return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    mode = null;
    pressing = true;
    // Acompanha o dedo pela tela inteira: mudar a pedra de lugar na bandeja solta o toque preso nela.
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });
  const move = (e: PointerEvent): void => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!mode && Math.hypot(dx, dy) > (e.pointerType === 'mouse' ? 8 : 14)) {
      // Para cima na sua vez: jogar. Para o lado (ou fora da vez): ordenar a mão.
      const up = dy < -12 && Math.abs(dy) > Math.abs(dx);
      if (up && isMyTurn() && ((selected && tileId(selected) === tileId(t)) || selectTile(t))) mode = 'play';
      else mode = 'sort';
      ghost = makeGhost();
      btn.classList.add(mode === 'sort' ? 'slot' : 'lifted');
      if (mode === 'sort') { sorting = true; playTick(); }
    }
    if (!mode) return;
    place(e);
    if (mode === 'sort') {
      moveInTray(btn, e.clientX);
      // Subiu para a mesa na sua vez: vira jogada.
      const tr = tray.getBoundingClientRect();
      if (e.clientY < tr.top - 30 && isMyTurn() && ((selected && tileId(selected) === tileId(t)) || selectTile(t))) {
        mode = 'play';
        btn.classList.remove('slot');
        btn.classList.add('lifted');
        place(e);
      }
    } else if (ghost) {
      ghost.classList.toggle('hot', !!targetAt(e.clientX, e.clientY - ghost.offsetHeight * 0.3));
    }
  };
  const end = (e: PointerEvent): void => {
    if (!start || e.pointerId !== start.id) return;
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    pressing = false;
    if (trayPending) queueMicrotask(() => { if (!pressing && !sorting) renderTray(); });
    const was = mode;
    start = null;
    mode = null;
    btn.classList.remove('lifted', 'slot');
    if (was) {
      const gr = ghost?.getBoundingClientRect() ?? null;
      const over = was === 'play' && e.type === 'pointerup' && ghost ? targetAt(e.clientX, e.clientY - ghost.offsetHeight * 0.3) : null;
      ghost?.remove();
      ghost = null;
      // Guarda a ordem que ficou na bandeja.
      handOrder = [...tray.querySelectorAll<HTMLElement>('.tile')].map((x) => x.dataset.id!);
      if (sorting) { sorting = false; playTick(); }
      if (over) playSelected(over.arm, gr);
      if (trayPending) renderTray();
      return;
    }
    if (e.type !== 'pointerup' || !isMyTurn()) return;
    // Toque simples: seleciona; tocar de novo na mesma pedra joga se só houver uma ponta.
    if (selected && tileId(selected) === tileId(t)) {
      if (targets.length === 1) playSelected(targets[0]!.arm, btn.getBoundingClientRect());
      else selectTile(null);
    } else {
      selectTile(t);
    }
  };
}

passBtn.addEventListener('click', () => { if (isMyTurn()) act({ tipo: 'PASSAR' }); });
galoBtn.addEventListener('click', () => act({ tipo: 'GALO' }));
fourBtn.addEventListener('click', () => { announce4 = !announce4; renderBar(); });

// ---------------------------------------------------------------------------
// Folhas: fim de mão, fim de partida, 5 carroças, menu
// ---------------------------------------------------------------------------
const sheet = $('#sheet');
function openSheet(html: string, actions: [string, () => void, boolean?][]): void {
  sheetOpen = true;
  (sheet.querySelector('.content') as HTMLElement).onclick = null;
  sheet.querySelector('.content')!.innerHTML = html;
  const row = sheet.querySelector('.actions')!;
  row.replaceChildren(...actions.map(([label, fn, main]) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (main) b.className = 'main';
    b.addEventListener('click', () => { closeSheet(); fn(); });
    return b;
  }));
  sheet.hidden = false;
  (row.querySelector('button.main') as HTMLElement | null)?.focus();
  if (fast && !params.has('ver')) setTimeout(() => (row.querySelector('button.main') as HTMLElement | null)?.click(), 20);
}
function closeSheet(): void {
  if (!sheetOpen) return;
  sheet.hidden = true;
  sheetOpen = false;
  renderAll();
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Pedrinha desenhada para o resumo (deitada). */
function miniTile(id: string): string {
  const t = parseTileId(id);
  if (!t) return '';
  const c = document.createElement('canvas');
  c.width = Math.round(40 * DPR);
  c.height = Math.round(20 * DPR);
  paintTile(c.getContext('2d')!, 0, 0, c.width, c.height, t.a, t.b);
  return `<img class="mini" src="${c.toDataURL()}" alt="${t.a}|${t.b}" width="40" height="20">`;
}

function teamBlock(t: number, label: string, total: number): string {
  const parts = Object.entries(handLog[t] ?? {}).map(([k, v]) => `<span>${esc(k)} <b>+${v}</b></span>`).join('');
  return `<div class="tb ${t === view!.team ? 'us' : 'them'}"><div><small>${label}</small><p>${parts || '<span>Sem pontos</span>'}</p></div><strong>+${total}</strong></div>`;
}

function playerRows(team: number, winner: number | null): string {
  const seats = [0, 1, 2, 3].filter((x) => x % 2 === team);
  const sum = (seat: number): number => (view!.revealed?.[seat] ?? []).reduce((n, id) => n + id.split('-').reduce((m, v) => m + Number(v), 0), 0);
  const rows = seats.map((seat) => {
    const tiles = view!.revealed?.[seat] ?? [];
    const tag = seat === winner ? '<em class="bateu">Bateu</em>' : '';
    return `<li><span class="nm">${esc(nameOf(seat))}</span>${tag}<span class="tl">${tiles.map(miniTile).join('')}</span><span class="pts">${tiles.length ? `${sum(seat)} pts` : ''}</span></li>`;
  }).join('');
  const total = seats.reduce((n, seat) => n + sum(seat), 0);
  return `<div class="pr"><div class="prh"><small>${team === view!.team ? 'Nós' : 'Eles'}</small><b>${total} pontos na mão</b></div><ul>${rows}</ul></div>`;
}

function showHandSummary(ev: GameEvent): void {
  if (!view) return;
  if (view.status !== 'playing') return; // o fim da partida mostra a própria folha
  const hp = view.handPoints;
  const t = view.team;
  let title = '', detail = '', winnerSeat: number | null = null;
  if (ev.type === 'DOMINO') {
    winnerSeat = ev.seat;
    title = `${ev.seat === me() ? 'Você bateu' : `${esc(nameOf(ev.seat))} bateu`}${ev.withDouble ? ' de carroça' : ''}`;
    detail = `Garagem de ${ev.garage} pontos para ${teamName(ev.to)}.`;
  } else if (ev.type === 'BLOCKED') {
    title = 'Jogo fechado';
    detail = ev.winner === null ? 'Empate na contagem: ninguém marca.' : `${teamName(ev.winner)} levam ${ev.points} pontos.`;
  }
  const html = `
    <p class="eyebrow">Mão ${view.hand.number} · Partida até ${view.targetScore}</p>
    <h2>${title}</h2>
    <p>${detail}</p>
    <p class="sec">Pontos desta mão</p>
    ${teamBlock(t, 'Nós', hp[t])}
    ${teamBlock(1 - t, 'Eles', hp[1 - t])}
    ${playerRows(t, winnerSeat)}
    ${playerRows(1 - t, winnerSeat)}
    <div class="totals"><div class="us"><small>Nós</small><b>${view.scores[t]}</b></div><div class="them"><small>Eles</small><b>${view.scores[1 - t]}</b></div></div>
    ${view.isHost ? '' : '<p class="note">A próxima mão começa em instantes.</p>'}`;
  openSheet(html, view.isHost
    ? [['Próxima mão', () => act({ tipo: 'PROXIMA_MAO' }), true]]
    : [['Ver a mesa', () => undefined, true]]);
}

function showFinal(): void {
  if (!view) return;
  const t = view.team;
  const won = view.winner === t;
  const html = `
    <p class="eyebrow">Partida encerrada</p>
    <h2>${won ? 'Vocês venceram!' : 'Eles venceram'}</h2>
    <p>${view.finishReason === 'passou com pedra na mão' ? 'Alguém passou com pedra na mão, o que encerra a partida.' : `Chegaram aos ${view.targetScore} pontos.`}</p>
    <p class="total">Nós <b>${view.scores[t]}</b> × <b>${view.scores[1 - t]}</b> Eles</p>
    ${view.isHost ? '' : '<p class="note">Quem criou a sala pode começar outra partida.</p>'}`;
  openSheet(html, view.isHost
    ? [['Jogar outra partida', () => act({ tipo: 'NOVA_PARTIDA' }), true], ['Sair da sala', leave]]
    : [['Ver a mesa', () => undefined, true], ['Sair da sala', leave]]);
  (window as unknown as { __done?: unknown }).__done = { winner: view.winner === t ? 'nos' : 'eles', scores: [view.scores[t], view.scores[1 - t]], hands: view.hand.number, reason: view.finishReason };
}

function showFive(): void {
  if (!view) return;
  const n = view.doublesDealtMine;
  openSheet(`<p class="eyebrow">Carroças</p><h2>Você recebeu ${n} carroças</h2><p>Fique com ${view.fiveDoubles} pontos e continue com essa mão, ou embaralhe as pedras de novo.</p>`, [
    [`Ficar com ${view.fiveDoubles} pontos`, () => act({ tipo: 'CINCO_CARROCAS', escolha: 'points' }), true],
    ['Embaralhar de novo', () => act({ tipo: 'CINCO_CARROCAS', escolha: 'reshuffle' })],
  ]);
}

function leave(): void {
  room.leaveRoom();
  location.replace(location.pathname);
}

$('#menuBtn').addEventListener('click', () => {
  const code = view?.code;
  const items: [string, () => void, boolean?][] = [
    ['Voltar ao jogo', () => undefined, true],
    [soundOn() ? 'Desligar o som' : 'Ligar o som', () => { setSound(!soundOn()); }],
    ['Aparência da mesa e das pedras', () => setTimeout(showLooks, 0)],
  ];
  if (room.inVoice) items.push(['Sair da chamada de voz', () => { room.leaveVoice(); renderVoice(); }]);
  if (view?.isHost && room.arbiter) items.push(['Recomeçar partida', () => room.arbiter?.newMatch()]);
  items.push(['Sair da sala', leave]);
  openSheet(`<p class="eyebrow">Menu</p><h2>${code ? `Sala ${code}` : 'Partida contra robôs'}</h2><p>${code ? 'Quem criou a sala é o juiz da partida: embaralha, distribui e confere cada jogada. Se alguém recarregar a página, volta para o mesmo lugar.' : 'Partida neste aparelho, contra três robôs, com as regras de Manaus.'}</p>`, items);
});

// ---------------------------------------------------------------------------
// Entrada: criar sala, entrar com código ou jogar sozinho
// ---------------------------------------------------------------------------
const lobby = $('#lobby');
const nameInput = $<HTMLInputElement>('#nome');
const codeInput = $<HTMLInputElement>('#codigo');
try { nameInput.value = localStorage.getItem('lg-domino-nome') ?? ''; } catch { /* sem armazenamento */ }
codeInput.value = cleanCode(params.get('sala') ?? '');

function myName(): string {
  const n = cleanName(nameInput.value || 'Jogador');
  try { localStorage.setItem('lg-domino-nome', n); } catch { /* sem armazenamento */ }
  return n;
}

function showStart(msg = ''): void {
  lobby.hidden = false;
  $('#lb-start').hidden = false;
  $('#lb-room').hidden = true;
  $('#lb-msg').textContent = msg;
  for (const b of lobby.querySelectorAll<HTMLButtonElement>('#lb-start button')) b.disabled = false;
}

function hideLobby(): void { lobby.hidden = true; }

let lobbyInfo: LobbyInfo | null = null;
function showRoom(l: LobbyInfo): void {
  lobbyInfo = l;
  renderVoice();
  if (!firstView) return; // já em jogo
  lobby.hidden = false;
  $('#lb-start').hidden = true;
  $('#lb-room').hidden = false;
  $('#lb-code').textContent = l.code;
  const rel = (p: number): number => (p + l.seat) % 4;
  const label = ['Você', 'Adversário', 'Parceiro', 'Adversário'];
  const rows = [0, 2, 1, 3].map((p) => {
    const s = l.seats[rel(p)]!;
    const who = p === 0 ? 'Você' : s.kind === 'vago' ? '<i>vago · robô se ninguém entrar</i>' : esc(s.name) + (s.online ? '' : ' <i>· fora do ar</i>');
    const mk = voices[rel(p)] ? '<span class="mk">● na chamada</span>' : '';
    return `<li class="${p === 0 || p === 2 ? 'us' : 'them'}"><small>${p === 0 || p === 2 ? 'Nós' : 'Eles'} · ${label[p]}${mk}</small><span>${who}</span></li>`;
  }).join('');
  $('#lb-seats').innerHTML = rows;
  renderConfig(l.config, l.isHost);
  $('#comecar').hidden = !l.isHost;
  $('#lb-wait').hidden = l.isHost;
  (window as unknown as { __code?: string }).__code = l.code;
  if (fast && l.isHost) {
    // Testes: ?modo=auto e ?tempo=0 ajustam a configuração antes de começar.
    const wantCfg: Partial<RoomConfig> = {};
    if (params.has('modo')) wantCfg.auto = params.get('modo') === 'auto';
    if (params.has('tempo')) wantCfg.tempo = params.get('tempo') !== '0';
    if ((wantCfg.auto !== undefined && wantCfg.auto !== l.config.auto) || (wantCfg.tempo !== undefined && wantCfg.tempo !== l.config.tempo)) { room.setConfig(wantCfg); return; }
    const want = Number(params.get('esperar') ?? 0);
    const humans = l.seats.filter((s) => s.kind === 'convidado').length;
    if (humans >= want) setTimeout(() => room.start(), 50);
  }
}

$('#criar').addEventListener('click', async () => {
  const name = myName();
  for (const b of lobby.querySelectorAll<HTMLButtonElement>('#lb-start button')) b.disabled = true;
  $('#lb-msg').textContent = 'Abrindo a sala…';
  try {
    await room.createHost(name);
  } catch {
    showStart('Não deu para abrir a sala daqui (sem conexão entre celulares neste endereço). Você pode jogar sozinho contra robôs.');
  }
});

$('#entrar').addEventListener('click', () => {
  const code = cleanCode(codeInput.value);
  if (code.length !== 4) { $('#lb-msg').textContent = 'O código da sala tem 4 letras ou números.'; codeInput.focus(); return; }
  const name = myName();
  $('#lb-start').hidden = true;
  $('#lb-room').hidden = false;
  $('#lb-code').textContent = code;
  $('#lb-seats').innerHTML = '';
  $('#comecar').hidden = true;
  $('#lb-wait').hidden = false;
  room.joinGuest(code, name);
});

codeInput.addEventListener('input', () => { codeInput.value = cleanCode(codeInput.value); });
$('#sozinho').addEventListener('click', () => room.createSolo(myName()));
$('#comecar').addEventListener('click', () => room.start());
$('#sairSala').addEventListener('click', leave);
$('#convidar').addEventListener('click', async () => {
  const code = $('#lb-code').textContent ?? '';
  const url = `${location.origin}${location.pathname}?sala=${code}`;
  const text = `Bora jogar dominó? Sala ${code}: ${url}`;
  try {
    if (navigator.share) { await navigator.share({ title: 'Dominó - Ladies and Gentlemen', text, url }); return; }
  } catch { /* cancelado ou bloqueado: copia */ }
  try { await navigator.clipboard.writeText(text); $('#lb-status').textContent = 'Link copiado. Mande para a turma.'; }
  catch { $('#lb-status').textContent = `Mande este link: ${url}`; }
});

// ---------------------------------------------------------------------------
// Configuração da partida (tela do código da sala)
// ---------------------------------------------------------------------------
function renderConfig(c: RoomConfig, isHost: boolean): void {
  const box = $('#lb-config');
  box.classList.toggle('ro', !isHost);
  for (const seg of box.querySelectorAll<HTMLElement>('.seg')) {
    const k = seg.dataset.k as keyof RoomConfig;
    for (const b of seg.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', String((b.dataset.v === '1') === c[k]));
      b.disabled = !isHost;
    }
  }
  $('#cfg-tempo').textContent = c.tempo
    ? 'Cada jogador tem 20 segundos; se o tempo acabar, o juiz joga a primeira pedra que encaixa.'
    : 'Sem relógio: cada um joga no seu tempo.';
  $('#cfg-auto').textContent = c.auto
    ? 'Os pontos da mesa entram sozinhos, o galo é marcado sozinho e, sem pedra que encaixe, o juiz passa por você. Sem botões Passei e Galo.'
    : 'Como hoje: você escolhe quanto a mesa marcou, aperta Galo e Passei. Errar ou esquecer tem as penalidades da regra.';
  $('#cfg-who').textContent = isHost ? 'Você escolhe; os convidados veem a configuração antes de começar.' : 'Quem criou a sala escolhe a configuração.';
}

for (const seg of document.querySelectorAll<HTMLElement>('#lb-config .seg')) {
  seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b || b.disabled || !lobbyInfo?.isHost) return;
    room.setConfig({ [seg.dataset.k as keyof RoomConfig]: b.dataset.v === '1' });
  });
}

// ---------------------------------------------------------------------------
// Chamada de voz
// ---------------------------------------------------------------------------
let voices = [false, false, false, false];
const MIC_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg>';
const MIC_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18M9 9v1a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.7-1.3M5 10a7 7 0 0 0 11.6 5.3M19 10a7 7 0 0 1-.5 2.6M12 17v5"/></svg>';

function voiceState(): 'off' | 'on' | 'mute' {
  if (!room.inVoice) return 'off';
  return room.voice?.muted ? 'mute' : 'on';
}

function renderVoice(): void {
  const st = voiceState();
  const online = room.role !== 'sozinho' && voiceSupported();
  const head = $<HTMLButtonElement>('#vozBtn');
  head.hidden = !online || !view;
  head.dataset.state = st;
  head.innerHTML = `${st === 'mute' ? MIC_OFF_SVG : MIC_SVG}<span>${st === 'off' ? 'Voz' : st === 'on' ? 'Aberto' : 'Mudo'}</span>`;
  head.setAttribute('aria-label', st === 'off' ? 'Entrar na chamada de voz' : st === 'on' ? 'Microfone aberto. Toque para silenciar' : 'Microfone mudo. Toque para falar');
  const lb = $<HTMLButtonElement>('#lb-voz');
  lb.hidden = !online;
  lb.dataset.state = st;
  lb.innerHTML = `${st === 'mute' ? MIC_OFF_SVG : MIC_SVG}<span>${st === 'off' ? 'Entrar na chamada' : st === 'on' ? 'Microfone aberto' : 'Microfone mudo'}</span>`;
  // Marcadores de quem está na chamada.
  if (view) {
    for (const el of chipsEl.querySelectorAll<HTMLElement>('.chip')) {
      const seat = seatAt(Number(el.dataset.pos));
      const m = el.querySelector<HTMLElement>('.mic')!;
      m.hidden = !voices[seat];
      m.innerHTML = MIC_SVG;
    }
  }
  const mm = $('#meMic');
  mm.hidden = st === 'off';
  mm.innerHTML = st === 'mute' ? MIC_OFF_SVG : MIC_SVG;
  mm.style.background = st === 'mute' ? '#7a2f26' : '';
  if (lobbyInfo && !lobby.hidden && !$('#lb-room').hidden) {
    const rel = (p: number): number => (p + lobbyInfo!.seat) % 4;
    $('#lb-seats').querySelectorAll('li').forEach((li, i) => {
      const seat = rel([0, 2, 1, 3][i]!);
      const small = li.querySelector('small')!;
      small.querySelector('.mk')?.remove();
      if (voices[seat]) small.insertAdjacentHTML('beforeend', '<span class="mk">● na chamada</span>');
    });
  }
}

function markTalking(seat: number, talking: boolean): void {
  if (seat === -1 || seat === me()) {
    document.querySelector('.bar .me')?.classList.toggle('talk', talking);
    $('#vozBtn').classList.toggle('talk', talking);
    return;
  }
  if (!view) return;
  chipsEl.querySelector(`.pos-${pos(seat)}`)?.classList.toggle('talk', talking);
}

async function voiceTap(): Promise<void> {
  const st = voiceState();
  if (st === 'off') {
    try {
      await room.joinVoice();
      toast('Você entrou na chamada. Com fone de ouvido o som fica melhor.', 'gold');
    } catch (e) {
      const name = (e as Error).name || (e as Error).message;
      const msg = VOICE_ERR[name] ?? VOICE_ERR[(e as Error).message] ?? 'Não deu para ligar o microfone.';
      if (!lobby.hidden) $('#lb-status').textContent = msg; else toast(msg, 'bad');
    }
  } else {
    room.setMuted(st === 'on');
  }
  renderVoice();
}
$('#vozBtn').addEventListener('click', () => { void voiceTap(); });
$('#lb-voz').addEventListener('click', () => { void voiceTap(); });

// ---------------------------------------------------------------------------
// Aparência (só neste aparelho)
// ---------------------------------------------------------------------------
function tilePreview(id: string): string {
  const prev = tileThemeId();
  applyTiles(id);
  const c = document.createElement('canvas');
  c.width = Math.round(26 * DPR);
  c.height = Math.round(52 * DPR);
  paintTile(c.getContext('2d')!, 0, 0, c.width, c.height, 6, 3);
  const url = c.toDataURL();
  applyTiles(prev);
  return url;
}

function showLooks(): void {
  const mesa = tableThemeId();
  const pedra = tileThemeId();
  const tables = TABLE_THEMES.map((t) => `<button class="look" data-mesa="${t.id}" aria-pressed="${t.id === mesa}"><span class="sw" style="${tableSwatch(t)}"></span>${esc(t.name)}</button>`).join('');
  const tiles = TILE_THEMES.map((t) => `<button class="look" data-pedra="${t.id}" aria-pressed="${t.id === pedra}"><img src="${tilePreview(t.id)}" width="26" height="52" alt="">${esc(t.name)}</button>`).join('');
  openSheet(`<p class="eyebrow">Aparência</p><h2>Mesa e pedras</h2><p class="note">Muda só neste aparelho; cada jogador escolhe a sua.</p>
    <p class="sec">Mesa</p><div class="looks">${tables}</div>
    <p class="sec">Pedras</p><div class="looks">${tiles}</div>`, [['Pronto', () => undefined, true]]);
  (sheet.querySelector('.content') as HTMLElement).onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.look');
    if (!b) return;
    if (b.dataset.mesa) applyTable(b.dataset.mesa);
    if (b.dataset.pedra) applyTiles(b.dataset.pedra);
    const group = b.dataset.mesa ? '[data-mesa]' : '[data-pedra]';
    sheet.querySelectorAll(group).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (view) { renderTray(); drawBoard(); }
  };
}
for (const b of document.querySelectorAll<HTMLButtonElement>('.lookBtn')) b.addEventListener('click', showLooks);

// ---------------------------------------------------------------------------
// Modo de teste automático (?auto): joga sozinho por este aparelho, pela mesma rede.
// ---------------------------------------------------------------------------
let autoVersion = -1;
function autoAct(): void {
  if (!fast || !view || view.version === autoVersion) return;
  autoVersion = view.version;
  if (view.countOptions) {
    const tp = view.hand.board ? tablePoints(view.hand.board) : 0;
    act({ tipo: 'CONTAR', opcao: Math.max(0, view.countOptions.indexOf(tp)) });
  }
  if (view.canChooseFiveDoubles) { act({ tipo: 'CINCO_CARROCAS', escolha: 'points' }); return; }
  if (view.status === 'playing' && view.hand.phase === 'playing' && view.hand.turn === me()) {
    const p = view.legal[0];
    setTimeout(() => act(p ? { tipo: 'JOGAR_PECA', peca: p.tile, ponta: p.arm } : { tipo: 'PASSAR' }), 5);
  }
}

// ---------------------------------------------------------------------------
// Início
// ---------------------------------------------------------------------------
addEventListener('resize', () => { if (view) { sizeCanvases(); renderTray(); } });

const session = loadSession();
if (fast && params.has('criar')) {
  nameInput.value = params.get('nome') ?? 'Anfitrião';
  $('#criar').click();
} else if (fast && params.has('entrar')) {
  nameInput.value = params.get('nome') ?? 'Convidado';
  codeInput.value = cleanCode(params.get('entrar') ?? '');
  $('#entrar').click();
} else if (fast && params.has('sozinho')) {
  room.createSolo('Você');
} else if (session && session.papel === 'anfitriao') {
  // Recarregou a página: recria a sala com o mesmo código e o estado salvo.
  showStart('Recuperando a sua sala…');
  room.createHost(session.nome, session.codigo).catch(() => showStart('Não deu para recuperar a sala. Crie outra.'));
} else if (session && session.papel === 'convidado') {
  nameInput.value = session.nome;
  codeInput.value = session.codigo;
  $('#entrar').click();
} else {
  showStart();
}

// Ganchos de teste automatizado.
const w = window as unknown as { __view?: () => NetView | null; __room?: Room; __sounds?: Record<string, () => void>; __firstTarget?: () => { x: number; y: number } | null };
w.__view = () => view;
w.__sounds = { playClack, playDeal, playError, playKnock, playPoints, playRooster, playTick, playTimerTick, playYourTurn };
w.__room = room;
w.__firstTarget = () => {
  const t = targets[0];
  if (!t) return null;
  const p = toPx(t.rect);
  const br = board.getBoundingClientRect();
  return { x: br.left + p.x + p.w / 2, y: br.top + p.y + p.h / 2 };
};
