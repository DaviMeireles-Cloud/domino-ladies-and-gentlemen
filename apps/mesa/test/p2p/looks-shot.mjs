import puppeteer from 'puppeteer-core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const combos = [['azul','ebano'],['vinho','colorida'],['grafite','jade'],['carvalho','ambar']];
for (const [m, p] of combos) {
  const page = await (await b.createBrowserContext()).newPage();
  await page.setRequestInterception(true);
  page.on('request', (r) => r.url().includes('jsdelivr') ? r.respond({ status: 200, contentType: 'text/css', body: '' }) : r.continue());
  await page.setViewport({ width: 360, height: 780, deviceScaleFactor: 2, isMobile: true });
  await page.goto('http://127.0.0.1:8766/index.html');
  await page.evaluate((m, p) => { localStorage.setItem('lg-domino-mesa', m); localStorage.setItem('lg-domino-pedra', p); }, m, p);
  await page.reload();
  await page.click('#sozinho');
  await sleep(9000);
  await page.screenshot({ path: `/tmp/shots/tema-${m}-${p}.png` });
}
const page = await (await b.createBrowserContext()).newPage();
await page.setRequestInterception(true);
page.on('request', (r) => r.url().includes('jsdelivr') ? r.respond({ status: 200, contentType: 'text/css', body: '' }) : r.continue());
await page.setViewport({ width: 360, height: 780, deviceScaleFactor: 2, isMobile: true });
await page.goto('http://127.0.0.1:8766/index.html');
await page.click('.lookBtn');
await sleep(600);
await page.screenshot({ path: '/tmp/shots/aparencia.png' });
await b.close();
