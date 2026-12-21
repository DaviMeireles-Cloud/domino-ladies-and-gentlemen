// Simula o caso do iPhone: a ligação direta WebRTC do convidado nunca abre (sem
// candidatos ICE). O convidado precisa cair sozinho no retransmissor e jogar.
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';
const BASE = 'http://127.0.0.1:8766/index.html';
const Q = 'servidor=127.0.0.1:9000&broker=ws://127.0.0.1:8899';
const PEERJS = readFileSync(new URL('../../../../node_modules/peerjs/dist/peerjs.min.js', import.meta.url).pathname, 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = ['--no-sandbox', '--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns'];
const hostB = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args });
const guestB = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: [...args, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] });
async function open(browser, url, statuses, mute = false) {
  const page = await (await browser.createBrowserContext()).newPage();
  if (mute) await page.evaluateOnNewDocument(() => {
    // Ligação direta muda: nenhum candidato ICE sai nem entra. Não abre, não dá erro.
    const Orig = window.RTCPeerConnection;
    window.RTCPeerConnection = function (cfg) {
      const pc = new Orig(cfg);
      pc.addIceCandidate = () => Promise.resolve();
      Object.defineProperty(pc, 'onicecandidate', { set() {}, get() { return null; } });
      const add = pc.addEventListener.bind(pc);
      pc.addEventListener = (t, f, o) => (t === 'icecandidate' ? undefined : add(t, f, o));
      return pc;
    };
    window.RTCPeerConnection.prototype = Orig.prototype;
  });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', (r) => r.url().includes('peerjs@') ? r.respond({ status: 200, contentType: 'application/javascript', body: PEERJS }) : r.url().includes('jsdelivr') ? r.respond({ status: 200, contentType: 'text/css', body: '' }) : r.continue());
  page.on('console', (m) => { if (statuses) statuses.push(m.text()); });
  await page.goto(url);
  return { page, errs };
}
const host = await open(hostB, `${BASE}?auto&criar&esperar=60&nome=Ana&${Q}`);
await host.page.waitForFunction(() => window.__code, { timeout: 20000 });
const code = await host.page.evaluate(() => window.__code);
const t0 = Date.now();
const guest = await open(guestB, `${BASE}?auto&entrar=${code}&nome=Iphone&${Q}`, null, true);
const seen = new Set();
let joinedAt = 0;
for (let i = 0; i < 120 && !joinedAt; i++) {
  const st = await guest.page.evaluate(() => document.body.innerText.match(/(Conectando à sala…|Ligação direta demorando[^\n]*|Conectado[^\n]*|Reconectando…)/g) ?? []);
  st.forEach((s) => seen.add(s));
  if (st.some((s) => s.startsWith('Conectado'))) joinedAt = Date.now();
  await sleep(250);
}
console.log('mensagens vistas pelo convidado:', [...seen].join(' → '));
console.log('entrou na sala em', joinedAt ? ((joinedAt - t0) / 1000).toFixed(1) + ' s' : 'NÃO ENTROU');
const lobby = await host.page.evaluate(() => document.body.innerText);
console.log('anfitrião vê o convidado:', /Iphone/.test(lobby) ? 'SIM' : 'NÃO');
await host.page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /Começar partida/.test(b.textContent))?.click());
const res = await Promise.all([host, guest].map((p) => p.page.waitForFunction(() => window.__done, { timeout: 300000 }).then(() => p.page.evaluate(() => window.__done))));
console.log('fim: anfitrião', JSON.stringify(res[0].scores), '· convidado', JSON.stringify(res[1].scores));
console.log('erros:', [...host.errs, ...guest.errs].join(' | ') || 'nenhum');
await hostB.close(); await guestB.close();
