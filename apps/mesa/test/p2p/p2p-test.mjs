// Teste P2P real: 1 anfitrião + N convidados, cada um num perfil de navegador isolado
// (localStorage separado), conectados por WebRTC via um PeerServer local.
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';

const BASE = 'http://127.0.0.1:8766/index.html';
const SRV = 'servidor=127.0.0.1:9000' + (process.env.EXTRA ? '&' + process.env.EXTRA : '');
const PEERJS = readFileSync('' + new URL('../../../../node_modules/peerjs/dist/peerjs.min.js', import.meta.url).pathname + '', 'utf8');
const scenario = process.argv[2] ?? 'full';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns'],
});

async function player(label, url, opts = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts|fontsource|ERR_TUNNEL|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('peerjs@1.5.5')) req.respond({ status: 200, contentType: 'application/javascript', body: PEERJS });
    else if (u.includes('cdn.jsdelivr.net')) req.respond({ status: 200, contentType: 'text/css', body: '' });
    else req.continue();
  });
  await page.setViewport({ width: 412, height: 892, deviceScaleFactor: opts.dpr ?? 1, isMobile: true });
  await page.goto(url, { waitUntil: 'load' });
  return { label, page, errs, ctx };
}

const code = async (p) => { await p.page.waitForFunction(() => window.__code, { timeout: 30000 }); return p.page.evaluate(() => window.__code); };
const done = (p, t = 300000) => p.page.waitForFunction(() => window.__done, { timeout: t }).then(() => p.page.evaluate(() => window.__done));
const view = (p) => p.page.evaluate(() => window.__view?.());

if (scenario === 'full') {
  // Partida inteira com 4 pessoas reais (todas no piloto automático), sem robôs.
  const host = await player('anfitrião', `${BASE}?auto&criar&esperar=3&nome=Ana&${SRV}`);
  const c = await code(host);
  console.log('código da sala:', c);
  const guests = [];
  for (const n of ['Bia', 'Caio', 'Duda']) guests.push(await player(n, `${BASE}?auto&entrar=${c}&nome=${n}&${SRV}`));
  const all = [host, ...guests];
  const results = await Promise.all(all.map((p) => done(p)));
  const views = await Promise.all(all.map(view));
  all.forEach((p, i) => console.log(`${p.label.padEnd(10)} assento ${views[i].seat} · ${JSON.stringify(results[i])} · tipos ${views[i].kinds.join('/')} · erros: ${p.errs.length ? p.errs.join(' | ') : 'nenhum'}`));
  // Coerência: todos veem o mesmo placar (Nós/Eles conforme a dupla).
  const byTeam = views.map((v, i) => ({ team: v.team, nos: results[i].scores[0], eles: results[i].scores[1] }));
  const t0 = byTeam.filter((x) => x.team === 0), t1 = byTeam.filter((x) => x.team === 1);
  const ok = t0.every((x) => x.nos === t0[0].nos && x.eles === t0[0].eles) && t1.every((x) => x.nos === t0[0].eles && x.eles === t0[0].nos);
  console.log('placar igual em todos os aparelhos:', ok ? 'SIM' : 'NÃO');
  // Segurança: a visão de um convidado não tem as pedras dos outros.
  const gv = views[1];
  const leaked = JSON.stringify(gv).includes('"hands"') || ('hands' in gv.hand);
  console.log('convidado só recebe as próprias pedras:', !leaked && Array.isArray(gv.myTiles) ? 'SIM' : 'NÃO');
}

if (scenario === 'reconnect') {
  // Anfitrião + 1 convidado + 2 robôs; recarrega o convidado e depois o anfitrião no meio da partida.
  const host = await player('anfitrião', `${BASE}?auto&criar&esperar=1&nome=Ana&${SRV}`);
  const c = await code(host);
  const guest = await player('Bia', `${BASE}?auto&entrar=${c}&nome=Bia&${SRV}`);
  await guest.page.waitForFunction(() => window.__view?.()?.hand?.board, { timeout: 60000 });
  const before = await view(guest);
  console.log('convidado jogando no assento', before.seat, '· mão', before.hand.number);
  await guest.page.reload({ waitUntil: 'load' }); // sem ?entrar: volta pela sessão salva
  await guest.page.goto(`${BASE}?auto&${SRV}`, { waitUntil: 'load' });
  await guest.page.waitForFunction(() => window.__view?.(), { timeout: 60000 });
  const after = await view(guest);
  console.log('convidado recarregou e voltou ao assento', after.seat, after.seat === before.seat ? '(o mesmo)' : '(DIFERENTE!)', '· pedras na mão:', after.myTiles.length);
  // Recarrega o anfitrião: ele recria a sala com o mesmo código e o estado salvo.
  const vHostBefore = await view(host);
  await host.page.goto(`${BASE}?auto&${SRV}`, { waitUntil: 'load' });
  await host.page.waitForFunction(() => window.__view?.(), { timeout: 90000 });
  const vHostAfter = await view(host);
  console.log('anfitrião recarregou: mesma sala', vHostAfter.code === c ? 'SIM' : 'NÃO', '· placar antes', vHostBefore.scores.join('×'), 'depois', vHostAfter.scores.join('×'));
  const [rh, rg] = await Promise.all([done(host), done(guest)]);
  console.log('partida terminou nos dois:', JSON.stringify(rh), JSON.stringify(rg));
  console.log('erros:', [...host.errs, ...guest.errs].join(' | ') || 'nenhum');
}

if (scenario === 'cheat') {
  // Convidado mal-intencionado: tenta jogar pedra que não tem, jogar fora da vez e se passar por outro assento.
  const host = await player('anfitrião', `${BASE}?criar&${SRV}`);
  await host.page.evaluate(() => { document.getElementById('nome').value = 'Ana'; document.getElementById('criar').click(); });
  const c = await code(host);
  const guest = await player('Bia', `${BASE}?${SRV}`);
  await guest.page.evaluate((c) => { document.getElementById('nome').value = 'Bia'; document.getElementById('codigo').value = c; document.getElementById('entrar').click(); }, c);
  await sleep(2500);
  await host.page.evaluate(() => document.getElementById('comecar').click());
  await guest.page.waitForFunction(() => window.__view?.(), { timeout: 30000 });
  const gv = await view(guest);
  const notMine = ['0-0','0-1','0-2','0-3','0-4','0-5','0-6','1-1','1-2','1-3','1-4','1-5','1-6','2-2','2-3','2-4','2-5','2-6','3-3','3-4','3-5','3-6','4-4','4-5','4-6','5-5','5-6','6-6'].find((t) => !gv.myTiles.includes(t));
  const hostBefore = await view(host);
  // Envia ações forjadas direto pela conexão (como um cliente adulterado faria).
  await guest.page.evaluate((t) => {
    const room = window.__room;
    room.act({ tipo: 'JOGAR_PECA', peca: t, ponta: 'opening' });
    room.act({ tipo: 'JOGAR_PECA', peca: '6-6', ponta: 'opening', seat: 0 });
    room.act({ tipo: 'PROXIMA_MAO' });
    room.act({ tipo: 'COMPRAR' });
    room.act({ tipo: 'NADA', x: 1 });
  }, notMine);
  await sleep(2000);
  const hostAfter = await view(host);
  const toasts = await guest.page.evaluate(() => [...document.querySelectorAll('.toast')].map((e) => e.textContent));
  console.log('versão do estado no anfitrião antes/depois:', hostBefore.version, '→', hostAfter.version, '· convidado tinha 6-6 e era a vez dele:', gv.myTiles.includes('6-6') && gv.hand.turn === gv.seat);
  console.log('respostas recebidas pelo convidado:', toasts.join(' / '));
  console.log('erros:', [...host.errs, ...guest.errs].join(' | ') || 'nenhum');
}

if (scenario === 'ui') {
  const host = await player('anfitrião', `${BASE}?${SRV}`, { dpr: 2 });
  await host.page.evaluate(() => { document.getElementById('nome').value = 'Meireles'; document.getElementById('criar').click(); });
  const c = await code(host);
  const guest = await player('Bia', `${BASE}?sala=${c}&${SRV}`, { dpr: 2 });
  await guest.page.screenshot({ path: './ui-1-entrada.png' });
  await guest.page.evaluate(() => { document.getElementById('nome').value = 'Bia'; document.getElementById('entrar').click(); });
  await sleep(3000);
  await host.page.screenshot({ path: './ui-2-sala-anfitriao.png' });
  await host.page.evaluate(() => document.getElementById('comecar').click());
  await guest.page.waitForFunction(() => window.__view?.(), { timeout: 30000 });
  await sleep(6000);
  await guest.page.screenshot({ path: './ui-3-mesa-convidado.png' });
  await host.page.screenshot({ path: './ui-4-mesa-anfitriao.png' });
  console.log('erros:', [...host.errs, ...guest.errs].join(' | ') || 'nenhum');
}

await browser.close();
