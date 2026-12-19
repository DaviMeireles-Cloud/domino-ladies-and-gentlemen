/**
 * Mesa jogável (offline, contra 3 robôs) usando o motor de regras real (@domino/rules).
 * Mecânica de referência: Dominó Manauara — mesa vista de cima, jogadores no topo,
 * mão em bandeja embaixo, tocar a pedra e depois a ponta (ou arrastar até a ponta).
 * Aqui o próprio aparelho faz o papel do árbitro; no produto final quem decide é o servidor.
 */
import {
  apply,
  armEnd,
  createMatch,
  hasPlayable,
  isDouble,
  legalPlays,
  pips,
  secureSeed,
  teamOf,
  tileId,
  tablePoints,
} from '@domino/rules';
import type { Arm, Command, GameEvent, MatchState, Seat, Tile } from '@domino/rules';
import { bounds, layoutBoard, openingRect, targetRect, type Layout, type Rect } from './layout';
import { feltNoise, paintTile, tileImage, woodGrain } from './tile-art';

const ME: Seat = 0;
const NAMES = ['Você', 'Helena', 'Augusto', 'Vicente'];
const ROLES = ['Você', 'Adversária', 'Parceiro', 'Adversário'];
const INITIALS = ['V', 'H', 'A', 'V'];
const TEAM = ['Nós', 'Eles'];
const TURN_MS = 12000;

const $ = <T extends HTMLElement>(s: string): T => document.querySelector(s) as T;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------
let state: MatchState = createMatch(secureSeed()).state;
let selected: Tile | null = null;
let targets: { arm: Arm | 'opening'; rect: Rect }[] = [];
let hiddenKey: string | null = null;
let lastKey: string | null = null;
let announce4 = false;
let soundOn = true;
let sheetOpen = false;
const galoDecision = new Map<string, boolean>();
const fast = new URLSearchParams(location.search).has('auto');

// ---------------------------------------------------------------------------
// Som e vibração
// ---------------------------------------------------------------------------
let audio: AudioContext | null = null;
function clack(strength = 1): void {
  if (!soundOn) return;
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    for (const [dt, f, g] of [[0, 2400, 0.45], [0.04, 1500, 0.2]] as const) {
      const len = 0.035;
      const buf = audio.createBuffer(1, Math.floor(audio.sampleRate * len), audio.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / ch.length, 3);
      const src = audio.createBufferSource();
      src.buffer = buf;
      const bp = audio.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f;
      bp.Q.value = 1.3;
      const gain = audio.createGain();
      gain.gain.value = g * strength;
      src.connect(bp).connect(gain).connect(audio.destination);
      src.start(t + dt);
    }
  } catch { /* sem som */ }
  try { navigator.vibrate?.(10); } catch { /* sem vibração */ }
}

// ---------------------------------------------------------------------------
// Texturas e montagem do topo
// ---------------------------------------------------------------------------
document.documentElement.style.setProperty('--felt-noise', `url(${feltNoise()})`);
document.documentElement.style.setProperty('--wood', `url(${woodGrain()})`);

const chipsEl = $('#chips');
for (const seat of [1, 2, 3] as Seat[]) {
  const el = document.createElement('div');
  el.className = `chip seat-${seat}`;
  el.dataset.seat = String(seat);
  el.innerHTML = `
    <div class="av"><span>${INITIALS[seat]}</span><i class="ring"></i></div>
    <div class="who"><small>${ROLES[seat]}</small><b>${NAMES[seat]}</b><span class="backs"></span></div>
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
let view = { s: 24, ox: 0, oy: 0 };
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
  if (!rects.length) { view = { s: u0, ox: cw / 2, oy: ch / 2 }; return; }
  const b = bounds(rects);
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const s = Math.min(u0 * 1.35, (cw - pad * 2) / bw, (ch - pad * 2) / bh);
  view = { s, ox: cw / 2 - ((b.x0 + b.x1) / 2) * s, oy: ch / 2 - ((b.y0 + b.y1) / 2) * s };
}

function toPx(r: Rect): { x: number; y: number; w: number; h: number } {
  const gap = view.s * 0.05;
  return {
    x: view.ox + (r.cx - r.w / 2) * view.s + gap,
    y: view.oy + (r.cy - r.h / 2) * view.s + gap,
    w: r.w * view.s - gap * 2,
    h: r.h * view.s - gap * 2,
  };
}

function refreshLayout(): void {
  const b = state.hand.board;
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
      bctx.shadowBlur = view.s * 0.6;
      bctx.fillStyle = 'rgba(226,190,120,.55)';
      bctx.beginPath();
      bctx.roundRect(p.x - 2, p.y - 2, p.w + 4, p.h + 4, view.s * 0.2);
      bctx.fill();
      bctx.restore();
    }
    const { img, pad } = tileImage(r.v1, r.v2, p.w * DPR, p.h * DPR);
    bctx.drawImage(img, p.x - pad / DPR, p.y - pad / DPR, img.width / DPR, img.height / DPR);
  }
  for (const t of targets) {
    const p = toPx(t.rect);
    bctx.save();
    bctx.fillStyle = 'rgba(226,190,120,.16)';
    bctx.strokeStyle = 'rgba(236,204,140,.95)';
    bctx.setLineDash([5, 4]);
    bctx.lineWidth = 1.6;
    bctx.beginPath();
    bctx.roundRect(p.x, p.y, p.w, p.h, view.s * 0.16);
    bctx.fill();
    bctx.stroke();
    bctx.fillStyle = '#f3dca6';
    bctx.font = `600 ${Math.max(10, Math.min(13, view.s * 0.42))}px Inter, system-ui, sans-serif`;
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.fillText('ponta', p.x + p.w / 2, p.y + p.h / 2);
    bctx.restore();
  }
  if (!state.hand.board && !targets.length) {
    bctx.fillStyle = 'rgba(244,234,216,.55)';
    bctx.font = '500 14px Inter, system-ui, sans-serif';
    bctx.textAlign = 'center';
    const req = state.hand.requirement;
    const who = state.hand.turn === ME ? 'Você sai' : `${NAMES[state.hand.turn]} sai`;
    bctx.fillText(req === 'double-six' ? `${who} com a carroça de sena` : req === 'any-double' ? `${who} com uma carroça` : `${who} com qualquer pedra`, cw / 2, ch / 2);
  }
}

// ---------------------------------------------------------------------------
// Interface (placar, jogadores, mão, botões)
// ---------------------------------------------------------------------------
const tray = $('#tray');
const statusEl = $('#status');
const passBtn = $<HTMLButtonElement>('#passBtn');
const galoBtn = $<HTMLButtonElement>('#galoBtn');
const fourBtn = $<HTMLButtonElement>('#fourBtn');
const countBox = $('#countBox');

function tileSize(): { w: number; h: number } {
  const avail = tray.clientWidth - 16;
  const w = Math.min(54, Math.floor((avail - 6 * 7) / 7));
  return { w, h: w * 2 };
}

function renderTray(): void {
  const hand = state.hand.hands[ME] ?? [];
  const { w, h } = tileSize();
  tray.replaceChildren();
  for (const t of hand) {
    const id = tileId(t);
    const b = document.createElement('button');
    b.className = 'tile';
    b.dataset.id = id;
    b.setAttribute('aria-label', `Pedra ${t.a} e ${t.b}`);
    if (selected && tileId(selected) === id) b.classList.add('sel');
    const c = document.createElement('canvas');
    c.width = Math.round(w * DPR);
    c.height = Math.round(h * DPR);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    paintTile(c.getContext('2d')!, 0, 0, c.width, c.height, t.a, t.b);
    b.append(c);
    attachTileInput(b, t);
    tray.append(b);
  }
}

function renderChips(): void {
  const h = state.hand;
  for (const el of chipsEl.querySelectorAll<HTMLElement>('.chip')) {
    const seat = Number(el.dataset.seat) as Seat;
    const n = h.hands[seat]?.length ?? 0;
    el.querySelector('.backs')!.innerHTML = `${'<i></i>'.repeat(n)}<span>${n}</span>`;
    el.classList.toggle('turn', h.phase === 'playing' && h.turn === seat && state.status === 'playing');
  }
}

function restartRing(el: Element | null): void {
  if (!el) return;
  el.classList.remove('run');
  void (el as HTMLElement).offsetWidth;
  el.classList.add('run');
}

function renderBar(): void {
  const h = state.hand;
  const mine = h.phase === 'playing' && h.turn === ME && state.status === 'playing';
  $('#s0').textContent = String(state.scores[0]);
  $('#s1').textContent = String(state.scores[1]);
  $('#handLabel').textContent = `Mão ${h.number} · até ${state.config.targetScore}`;
  document.body.classList.toggle('my-turn', mine);
  statusEl.textContent = state.status === 'finished'
    ? 'Partida encerrada'
    : h.phase === 'ended'
      ? 'Fim da mão'
      : mine
        ? (selected ? 'Toque na ponta onde quer jogar' : 'Sua vez de jogar!')
        : `Vez de ${NAMES[h.turn]}`;
  passBtn.disabled = !mine || !h.board;
  galoBtn.disabled = h.phase !== 'playing' || state.status !== 'playing';
  const can4 = h.phase === 'playing' && h.doublesDealt[ME] === 4 && !h.firstActionDone[ME] && !h.fourDoubles;
  fourBtn.hidden = !can4;
  fourBtn.setAttribute('aria-pressed', String(announce4));
  if (!can4) announce4 = false;

  const pc = h.pendingCount;
  if (pc && pc.seat === ME) {
    const btns = countBox.querySelector('.opts')!;
    if (countBox.dataset.v !== String(state.version)) {
      countBox.dataset.v = String(state.version);
      btns.replaceChildren(...pc.options.map((v, i) => {
        const b = document.createElement('button');
        b.textContent = v === 0 ? 'Sem pontos' : String(v);
        if (v === 0) b.className = 'zero';
        b.addEventListener('click', () => send({ type: 'CHOOSE_COUNT', seat: ME, optionIndex: i }));
        return b;
      }));
    }
    countBox.hidden = false;
  } else {
    countBox.hidden = true;
  }
}

function renderAll(): void {
  renderChips();
  renderBar();
  renderTray();
  drawBoard();
}

// ---------------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------------
function toast(text: string, tone: 'gold' | 'plain' | 'bad' = 'plain'): void {
  const box = $('#toasts');
  const lastToast = box.lastElementChild as HTMLElement | null;
  if (lastToast && lastToast.textContent === text && !lastToast.classList.contains('out')) return;
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = text;
  box.append(el);
  while (box.children.length > 3) box.firstElementChild!.remove();
  setTimeout(() => el.classList.add('out'), fast ? 300 : 2600);
  setTimeout(() => el.remove(), fast ? 600 : 3100);
}

function bubble(seat: Seat, text: string): void {
  if (seat === ME) { toast(text); return; }
  const el = chipsEl.querySelector<HTMLElement>(`.seat-${seat} .bubble`)!;
  el.textContent = text;
  el.hidden = false;
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
  clearTimeout(Number(el.dataset.t));
  el.dataset.t = String(setTimeout(() => { el.hidden = true; }, fast ? 300 : 1600));
}

function bump(team: number): void {
  const el = $(`#s${team}`);
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

// ---------------------------------------------------------------------------
// Animação da pedra indo para a mesa
// ---------------------------------------------------------------------------
async function flyTile(seat: Seat, rect: Rect, from: DOMRect | null): Promise<void> {
  const dest = toPx(rect);
  const br = board.getBoundingClientRect();
  const dx = br.left + dest.x, dy = br.top + dest.y;
  const horiz = rect.w > rect.h;
  let sx: number, sy: number, sw: number, sh: number, rot0: number;
  if (from) {
    sw = from.width; sh = from.height; sx = from.left; sy = from.top;
    rot0 = horiz ? -Math.PI / 2 : 0;
  } else {
    const chip = chipsEl.querySelector(`.seat-${seat} .av`)!.getBoundingClientRect();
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

// ---------------------------------------------------------------------------
// Eventos do motor → tela
// ---------------------------------------------------------------------------
let pendingFrom: DOMRect | null = null;

async function playEvents(events: GameEvent[], prev: MatchState): Promise<void> {
  for (const ev of events) {
    switch (ev.type) {
      case 'HAND_DEALT':
        selected = null; targets = []; lastKey = null; announce4 = false;
        renderAll();
        if (ev.hand > 1) toast(`Mão ${ev.hand}: ${ev.starter === ME ? 'você sai' : `${NAMES[ev.starter]} sai`}`);
        break;
      case 'TILE_PLAYED': {
        selected = null; targets = [];
        const b = state.hand.board ?? prev.hand.board;
        if (!b) break;
        const lay = layoutBoard(b, HX, HY);
        const key = ev.arm === 'opening' ? 'opening' : `${ev.arm}-${b.arms[ev.arm].length - 1}`;
        const rect = lay.rects.find((r) => r.key === key);
        let from: DOMRect | null = null;
        if (ev.seat === ME) {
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
        if (ev.auto && ev.seat === ME) toast('Tempo esgotado: a pedra foi jogada sozinha', 'bad');
        break;
      }
      case 'PASSED':
        bubble(ev.seat, ev.seat === ME ? (ev.auto ? 'Tempo esgotado: você passou' : 'Você passou') : 'Passou');
        break;
      case 'PASS_POINTS':
        toast(`Passe: +${ev.points} para ${TEAM[ev.to]}`, ev.to === 0 ? 'gold' : 'plain');
        break;
      case 'ILLEGAL_PASS':
        toast(`${ev.seat === ME ? 'Você passou' : `${NAMES[ev.seat]} passou`} com pedra na mão: partida perdida`, 'bad');
        break;
      case 'COUNT_CHOSEN':
        if (ev.seat === ME) {
          if (ev.correct) toast(ev.truePoints ? `Contou certo: +${ev.truePoints}` : 'Certo: sem pontos', 'gold');
          else toast(`Errou: era ${ev.truePoints || 'sem pontos'}. ${ev.chosen ? `+${ev.chosen} para Eles` : ''}`.trim(), 'bad');
        } else if (ev.truePoints || !ev.correct) {
          bubble(ev.seat, ev.correct ? `Marcou ${ev.truePoints}` : `Errou a conta (${ev.chosen})`);
        }
        break;
      case 'COUNT_EXPIRED':
        if (ev.seat === ME && ev.lostPoints) toast(`Não marcou a tempo: perdeu ${ev.lostPoints}`, 'bad');
        break;
      case 'GALO_CALLED':
        bubble(ev.seat, 'Galo!');
        break;
      case 'GALO_RESOLVED':
        if (ev.happened && ev.called) toast(`Galo de ${ev.seat === ME ? 'você' : NAMES[ev.seat]}: +${ev.points} para ${TEAM[ev.to]}`, ev.to === 0 ? 'gold' : 'plain');
        else if (ev.happened) toast(`Deu galo e ninguém cantou: +${ev.points} para ${TEAM[ev.to]}`, ev.to === 0 ? 'gold' : 'bad');
        else toast(`Galo cantado sem acontecer: +${ev.points} para ${TEAM[ev.to]}`, ev.to === 0 ? 'gold' : 'bad');
        break;
      case 'GALO_FALSE_CALL':
        toast(`Galo sem galo: +${ev.points} para ${TEAM[ev.to]}`, ev.to === 0 ? 'gold' : 'bad');
        break;
      case 'FOUR_DOUBLES_ANNOUNCED':
        bubble(ev.seat, '4 carroças!');
        break;
      case 'FOUR_DOUBLES_COMPLETED':
        toast(`4 carroças deitadas: +${ev.points} para ${TEAM[ev.to]}`, ev.to === 0 ? 'gold' : 'plain');
        break;
      case 'FIVE_DOUBLES_CHOICE':
        toast(ev.choice === 'points' ? `${ev.seat === ME ? 'Você' : NAMES[ev.seat]} ficou com os 50 das carroças` : 'Carroças demais: pedras embaralhadas de novo');
        break;
      case 'OPENING_WITHOUT_DOUBLE':
        toast(`${ev.seat === ME ? 'Você não tem' : `${NAMES[ev.seat]} não tem`} carroça: +${ev.points} para ${TEAM[ev.to]}`);
        break;
      case 'POINTS':
        bump(ev.to);
        $(`#s${ev.to}`).textContent = String(state.scores[ev.to]);
        break;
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

// ---------------------------------------------------------------------------
// Comandos (fila única, para não misturar jogadas)
// ---------------------------------------------------------------------------
let chain: Promise<void> = Promise.resolve();
function send(cmd: Command): void {
  chain = chain.then(() => run(cmd)).catch((e) => { console.error(e); });
}

const ERR: Record<string, string> = {
  'tile-does-not-fit': 'Essa pedra não encaixa nas pontas',
  'opening-requirement': 'A saída precisa ser com a carroça pedida',
  'galo-already-called': 'Você já cantou o galo',
  'no-count-pending': 'A contagem já passou',
};

async function run(cmd: Command): Promise<void> {
  const res = apply(state, cmd);
  if (!res.ok) {
    if ('seat' in cmd && cmd.seat === ME && cmd.type !== 'TIMEOUT' && ERR[res.error]) toast(ERR[res.error]!, 'bad');
    return;
  }
  clearTimers();
  const prev = state;
  state = res.state;
  await playEvents(res.events, prev);
  if (!sheetOpen) renderAll();
  schedule();
}

// ---------------------------------------------------------------------------
// Robôs e relógio da vez
// ---------------------------------------------------------------------------
let timers: number[] = [];
function later(ms: number, fn: () => void): void { timers.push(window.setTimeout(fn, fast ? Math.min(ms, 15) : ms)); }
function clearTimers(): void { timers.forEach(clearTimeout); timers = []; }

function botPlay(seat: Seat): void {
  const h = state.hand;
  if (h.doublesDealt[seat] >= 5 && !h.firstActionDone[seat] && !h.fiveChoiceDone[seat]) {
    send({ type: 'CHOOSE_FIVE_DOUBLES', seat, choice: 'points' });
    return;
  }
  const plays = legalPlays(state, seat);
  if (!plays.length) { send({ type: 'PASS', seat }); return; }
  let best = plays[0]!, bestScore = -Infinity;
  for (const p of plays) {
    const cmd: Command = { type: 'PLAY', seat, tile: tileId(p.tile), arm: p.arm === 'opening' ? undefined : p.arm };
    const r = apply(state, cmd);
    if (!r.ok) continue;
    const pts = r.state.hand.board ? tablePoints(r.state.hand.board) : 0;
    const score = pts * 10 + pips(p.tile) + (isDouble(p.tile) ? 4 : 0) + Math.random();
    if (score > bestScore) { bestScore = score; best = p; }
  }
  const four = h.doublesDealt[seat] === 4 && !h.firstActionDone[seat] && !h.fourDoubles;
  send({ type: 'PLAY', seat, tile: tileId(best.tile), arm: best.arm === 'opening' ? undefined : best.arm, announceFourDoubles: four });
}

/** O robô "desconfia" do galo quando ninguém mais tem jogo (decide uma vez por jogada). */
function botWantsGalo(seat: Seat): boolean {
  const onBoard = state.hand.hands.reduce((n, h) => n + h.length, 0);
  const k = `${state.hand.number}-${onBoard}-${seat}`;
  if (!galoDecision.has(k)) {
    const others = ([0, 1, 2, 3] as Seat[]).filter((s) => s !== seat);
    const galo = others.every((s) => !hasPlayable(state, s));
    galoDecision.set(k, galo && Math.random() < 0.85);
  }
  return galoDecision.get(k)!;
}

function startClock(seat: Seat): void {
  for (const r of document.querySelectorAll('.ring.run, #timer.run')) r.classList.remove('run');
  restartRing(seat === ME ? $('#timer') : chipsEl.querySelector(`.seat-${seat} .ring`));
}

function schedule(): void {
  clearTimers();
  const h = state.hand;
  if (state.status !== 'playing' || h.phase !== 'playing' || sheetOpen) {
    for (const r of document.querySelectorAll('.ring.run, #timer.run')) r.classList.remove('run');
    return;
  }
  const pc = h.pendingCount;
  if (fast && pc && pc.seat === ME) {
    later(5, () => send({ type: 'CHOOSE_COUNT', seat: ME, optionIndex: pc.options.indexOf(pc.truePoints) }));
  }
  if (pc && pc.seat !== ME) {
    later(320, () => {
      const p = state.hand.pendingCount;
      if (!p || p.seat !== pc.seat) return;
      const correct = p.options.indexOf(p.truePoints);
      const pick = Math.random() < 0.08 ? (correct + 1) % 4 : correct;
      send({ type: 'CHOOSE_COUNT', seat: pc.seat, optionIndex: pick });
    });
  }
  const g = h.galo;
  if (g && g.seat !== ME && g.windowOpen && !g.called && botWantsGalo(g.seat)) {
    later(450, () => send({ type: 'CALL_GALO', seat: g.seat }));
  }
  const turn = h.turn;
  startClock(turn);
  if (turn !== ME) {
    let delay = 850 + Math.random() * 650;
    if (pc && pc.seat === ME) delay = 5000; // dá tempo de você contar
    later(delay, () => botPlay(turn));
  } else if (fast) {
    later(10, () => autoMe());
  } else {
    if (h.doublesDealt[ME] >= 5 && !h.firstActionDone[ME] && !h.fiveChoiceDone[ME]) { showFive(); return; }
    later(TURN_MS, () => send({ type: 'TIMEOUT', seat: ME }));
  }
}

/** Só no modo de teste automático (?auto): joga por você para validar partidas inteiras. */
function autoMe(): void {
  const h = state.hand;
  if (h.pendingCount?.seat === ME) {
    send({ type: 'CHOOSE_COUNT', seat: ME, optionIndex: h.pendingCount.options.indexOf(h.pendingCount.truePoints) });
  }
  if (h.doublesDealt[ME] >= 5 && !h.firstActionDone[ME] && !h.fiveChoiceDone[ME]) { send({ type: 'CHOOSE_FIVE_DOUBLES', seat: ME, choice: 'points' }); return; }
  const plays = legalPlays(state, ME);
  if (!plays.length) { send({ type: 'PASS', seat: ME }); return; }
  const p = plays[0]!;
  send({ type: 'PLAY', seat: ME, tile: tileId(p.tile), arm: p.arm === 'opening' ? undefined : p.arm });
}

// ---------------------------------------------------------------------------
// Toque e arraste
// ---------------------------------------------------------------------------
function myTurn(): boolean {
  return state.status === 'playing' && state.hand.phase === 'playing' && state.hand.turn === ME && !sheetOpen;
}

function computeTargets(t: Tile): void {
  const plays = legalPlays(state, ME).filter((p) => p.tile.a === t.a && p.tile.b === t.b);
  const b = state.hand.board;
  targets = plays.map((p) => {
    if (p.arm === 'opening' || !b) return { arm: 'opening' as const, rect: openingRect(t) };
    const lay = layoutBoard(b, HX, HY);
    return { arm: p.arm, rect: targetRect(lay, p.arm, armEnd(b, p.arm), t) };
  });
}

function selectTile(t: Tile | null): boolean {
  if (!t) { selected = null; targets = []; renderBar(); markSel(); drawBoard(); return false; }
  computeTargets(t);
  if (!targets.length) {
    selected = null;
    const btn = tray.querySelector(`[data-id="${tileId(t)}"]`);
    btn?.classList.remove('shake');
    void (btn as HTMLElement | null)?.offsetWidth;
    btn?.classList.add('shake');
    toast(state.hand.board ? 'Essa pedra não encaixa nas pontas' : 'A saída precisa ser com a carroça pedida', 'bad');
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
  const cmd: Command = { type: 'PLAY', seat: ME, tile: tileId(selected), arm: arm === 'opening' ? undefined : arm, announceFourDoubles: announce4 };
  send(cmd);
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
  if (!myTurn() || !selected) return;
  const t = targetAt(e.clientX, e.clientY);
  if (t) {
    const btn = tray.querySelector<HTMLElement>(`[data-id="${tileId(selected)}"]`);
    playSelected(t.arm, btn?.getBoundingClientRect() ?? null);
  }
});

function attachTileInput(btn: HTMLButtonElement, t: Tile): void {
  let start: { x: number; y: number; id: number } | null = null;
  let ghost: HTMLCanvasElement | null = null;
  let dragging = false;

  btn.addEventListener('pointerdown', (e) => {
    if (!myTurn()) return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    dragging = false;
  });
  btn.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    if (!dragging && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) {
      if (!(selected && tileId(selected) === tileId(t)) && !selectTile(t)) { start = null; return; }
      dragging = true;
      btn.setPointerCapture(e.pointerId);
      const src = btn.querySelector('canvas')!;
      ghost = document.createElement('canvas');
      ghost.className = 'ghost';
      ghost.width = src.width;
      ghost.height = src.height;
      ghost.getContext('2d')!.drawImage(src, 0, 0);
      ghost.style.width = src.style.width;
      ghost.style.height = src.style.height;
      document.body.append(ghost);
      btn.classList.add('lifted');
    }
    if (dragging && ghost) {
      ghost.style.transform = `translate(${e.clientX - ghost.offsetWidth / 2}px, ${e.clientY - ghost.offsetHeight * 0.8}px) rotate(-4deg)`;
      const over = targetAt(e.clientX, e.clientY - ghost.offsetHeight * 0.3);
      ghost.classList.toggle('hot', !!over);
    }
  });
  const end = (e: PointerEvent): void => {
    if (!start || e.pointerId !== start.id) return;
    const wasDrag = dragging;
    start = null;
    dragging = false;
    btn.classList.remove('lifted');
    if (wasDrag && ghost) {
      const gr = ghost.getBoundingClientRect();
      const over = e.type === 'pointerup' ? targetAt(e.clientX, e.clientY - ghost.offsetHeight * 0.3) : null;
      ghost.remove();
      ghost = null;
      if (over) playSelected(over.arm, gr);
      return;
    }
    if (e.type !== 'pointerup') return;
    // Toque simples: seleciona; tocar de novo na mesma pedra joga se só houver uma ponta.
    if (selected && tileId(selected) === tileId(t)) {
      if (targets.length === 1) playSelected(targets[0]!.arm, btn.getBoundingClientRect());
      else selectTile(null);
    } else {
      selectTile(t);
    }
  };
  btn.addEventListener('pointerup', end);
  btn.addEventListener('pointercancel', end);
}

passBtn.addEventListener('click', () => { if (myTurn()) send({ type: 'PASS', seat: ME }); });
galoBtn.addEventListener('click', () => send({ type: 'CALL_GALO', seat: ME }));
fourBtn.addEventListener('click', () => { announce4 = !announce4; renderBar(); });

// ---------------------------------------------------------------------------
// Folhas: fim de mão, fim de partida, 5 carroças, menu
// ---------------------------------------------------------------------------
const sheet = $('#sheet');
function openSheet(html: string, actions: [string, () => void, boolean?][]): void {
  sheetOpen = true;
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
  if (fast) setTimeout(() => (row.querySelector('button.main') as HTMLElement | null)?.click(), 20);
}
function closeSheet(): void { sheet.hidden = true; sheetOpen = false; }

function handTiles(seat: Seat): string {
  return (state.hand.hands[seat] ?? []).map((t) => `${t.a}|${t.b}`).join('  ') || '—';
}

function showHandSummary(ev: GameEvent): void {
  const hp = state.hand.handPoints;
  let title = '', detail = '';
  if (ev.type === 'DOMINO') {
    title = `${ev.seat === ME ? 'Você bateu' : `${NAMES[ev.seat]} bateu`}${ev.withDouble ? ' de carroça' : ''}!`;
    detail = `Garagem: <b>${ev.garage}</b>${ev.withDouble ? ` · batida de carroça: <b>+${ev.doubleBonus}</b>` : ''}`;
  } else if (ev.type === 'BLOCKED') {
    title = 'Jogo fechado';
    detail = `Nós: ${ev.sums[0]} pontos na mão · Eles: ${ev.sums[1]}. ${ev.winner === null ? 'Empate, ninguém marca.' : `${TEAM[ev.winner]} levam <b>${ev.points}</b>.`}`;
  }
  const html = `
    <p class="eyebrow">Fim da mão ${state.hand.number}</p>
    <h2>${title}</h2>
    <p>${detail}</p>
    <div class="handpts"><div><small>Nós nesta mão</small><b>+${hp[0]}</b></div><div><small>Eles nesta mão</small><b>+${hp[1]}</b></div></div>
    <div class="left"><small>Pedras que sobraram</small>
      <p>Helena: ${handTiles(1)}<br>Augusto: ${handTiles(2)}<br>Vicente: ${handTiles(3)}<br>Você: ${handTiles(0)}</p></div>
    <p class="total">Placar: Nós <b>${state.scores[0]}</b> × <b>${state.scores[1]}</b> Eles</p>`;
  openSheet(html, [['Próxima mão', () => send({ type: 'START_NEXT_HAND' }), true]]);
}

function showFinal(): void {
  const won = state.winner === 0;
  const html = `
    <p class="eyebrow">Partida encerrada</p>
    <h2>${won ? 'Vocês venceram!' : 'Eles venceram'}</h2>
    <p>${state.finishReason === 'passou com pedra na mão' ? 'Alguém passou com pedra na mão, o que encerra a partida.' : `Chegaram aos ${state.config.targetScore} pontos.`}</p>
    <p class="total">Nós <b>${state.scores[0]}</b> × <b>${state.scores[1]}</b> Eles</p>`;
  openSheet(html, [['Jogar outra partida', newMatch, true]]);
  (window as unknown as { __done?: unknown }).__done = { winner: state.winner, scores: state.scores, hands: state.hand.number, reason: state.finishReason };
}

function showFive(): void {
  const n = state.hand.doublesDealt[ME];
  openSheet(`<p class="eyebrow">Carroças</p><h2>Você recebeu ${n} carroças</h2><p>Fique com ${state.config.fiveDoubles} pontos e continue com essa mão, ou embaralhe as pedras de novo.</p>`, [
    [`Ficar com ${state.config.fiveDoubles} pontos`, () => send({ type: 'CHOOSE_FIVE_DOUBLES', seat: ME, choice: 'points' }), true],
    ['Embaralhar de novo', () => send({ type: 'CHOOSE_FIVE_DOUBLES', seat: ME, choice: 'reshuffle' })],
  ]);
}

function newMatch(): void {
  clearTimers();
  const m = createMatch(secureSeed());
  state = m.state;
  galoDecision.clear();
  void playEvents(m.events, state).then(() => { renderAll(); schedule(); });
}

$('#menuBtn').addEventListener('click', () => {
  clearTimers();
  openSheet(`<p class="eyebrow">Menu</p><h2>Mesa de teste</h2><p>Partida offline contra três robôs, com as regras de Manaus da Ladies and Gentlemen. No produto final, quem decide as jogadas é o servidor.</p>`, [
    ['Voltar ao jogo', () => schedule(), true],
    [soundOn ? 'Desligar o som' : 'Ligar o som', () => { soundOn = !soundOn; schedule(); }],
    ['Recomeçar partida', newMatch],
  ]);
});

// ---------------------------------------------------------------------------
// Início
// ---------------------------------------------------------------------------
addEventListener('resize', () => { sizeCanvases(); renderTray(); });
requestAnimationFrame(() => {
  sizeCanvases();
  renderAll();
  toast(state.hand.starter === ME ? 'Você tem a carroça de sena: é sua saída' : `${NAMES[state.hand.starter]} sai com a carroça de sena`);
  schedule();
});
// Ganchos de teste automatizado.
const w = window as unknown as { __state?: () => MatchState; __firstTarget?: () => { x: number; y: number } | null };
w.__state = () => state;
w.__firstTarget = () => {
  const t = targets[0];
  if (!t) return null;
  const p = toPx(t.rect);
  const br = board.getBoundingClientRect();
  return { x: br.left + p.x + p.w / 2, y: br.top + p.y + p.h / 2 };
};
void teamOf;
