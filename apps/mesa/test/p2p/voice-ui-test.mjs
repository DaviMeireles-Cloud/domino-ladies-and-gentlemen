// Chamada de voz com microfone simulado + painel de configuração + capturas da tela.
import puppeteer from 'puppeteer-core';
import { readFileSync, mkdirSync } from 'node:fs';
const BASE = 'http://127.0.0.1:8766/index.html';
const Q = 'servidor=127.0.0.1:9000&broker=ws://127.0.0.1:8899' + (process.env.EXTRA ? '&' + process.env.EXTRA : '');
const PEERJS = readFileSync(new URL('../../../../node_modules/peerjs/dist/peerjs.min.js', import.meta.url).pathname, 'utf8');
const OUT = process.env.OUT ?? '/tmp/shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--allow-loopback-in-peer-connection', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
async function open(url) {
  const ctx = await browser.createBrowserContext();
  await ctx.overridePermissions('http://127.0.0.1:8766', ['microphone']);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', (r) => r.url().includes('peerjs@') ? r.respond({ status: 200, contentType: 'application/javascript', body: PEERJS }) : r.url().includes('jsdelivr') ? r.respond({ status: 200, contentType: 'text/css', body: '' }) : r.continue());
  await page.setViewport({ width: 360, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(url);
  return { page, errs };
}
const host = await open(`${BASE}?auto&ver&criar&esperar=9&nome=Ana&${Q}`);
await host.page.waitForFunction(() => window.__code, { timeout: 20000 });
const code = await host.page.evaluate(() => window.__code);
const guest = await open(`${BASE}?auto&ver&entrar=${code}&nome=Bia&${Q}`);
await guest.page.waitForFunction(() => document.querySelector('#lb-seats')?.textContent.includes('Ana'), { timeout: 30000 });
await sleep(800);
await host.page.screenshot({ path: `${OUT}/1-anfitriao-config.png`, fullPage: true });
// Anfitrião muda para automático e sem tempo; o convidado precisa ver.
await host.page.click('#lb-config .seg[data-k="auto"] button[data-v="1"]');
await host.page.click('#lb-config .seg[data-k="tempo"] button[data-v="0"]');
await sleep(1500);
const guestCfg = await guest.page.evaluate(() => [...document.querySelectorAll('#lb-config button[aria-pressed="true"]')].map((b) => b.textContent));
console.log('convidado vê a configuração:', guestCfg.join(' + '));
// Os dois entram na chamada.
await host.page.click('#lb-voz');
await guest.page.click('#lb-voz');
await sleep(4000);
const st = async (p) => p.page.evaluate(() => ({ ...window.__room.voice?.stats, voices: window.__room.voices }));
console.log('voz anfitrião:', JSON.stringify(await st(host)), '· voz convidado:', JSON.stringify(await st(guest)));
await guest.page.screenshot({ path: `${OUT}/2-convidado-config-voz.png`, fullPage: true });
// Começa a partida.
await host.page.click('#comecar');
await guest.page.waitForFunction(() => window.__view?.(), { timeout: 20000 });
await sleep(4500);
const v = await guest.page.evaluate(() => { const x = window.__view(); return { auto: x.autoScoring, tempo: x.turnSeconds, passVis: getComputedStyle(document.querySelector('#passBtn')).display, galoVis: getComputedStyle(document.querySelector('#galoBtn')).display, counts: [...document.querySelectorAll('.chip .cnt')].map((e) => e.textContent), mics: [...document.querySelectorAll('.chip .mic')].map((e) => !e.hidden), voz: document.querySelector('#vozBtn').textContent }; });
console.log('na mesa (convidado):', JSON.stringify(v));
await guest.page.screenshot({ path: `${OUT}/3-mesa-convidado.png` });
await sleep(3000);
console.log('voz depois de 7 s:', JSON.stringify(await st(host)), JSON.stringify(await st(guest)));
// Mudo (fecha antes a folha de resumo, se a mão tiver acabado)
await guest.page.evaluate(() => { const s = document.querySelector('#sheet'); if (s && !s.hidden) s.querySelector('.actions button')?.click(); });
await sleep(300);
console.log('folha aberta antes do toque:', await guest.page.evaluate(() => !document.querySelector('#sheet').hidden));
await guest.page.click('#vozBtn');
await sleep(300);
const before = (await st(guest)).sent;
await sleep(2000);
const after = (await st(guest)).sent;
console.log('mudo: quadros enviados em 2 s =', after - before, '· botão:', await guest.page.$eval('#vozBtn', (b) => b.textContent));
console.log('erros:', [...host.errs, ...guest.errs].join(' | ') || 'nenhum');
await browser.close();
