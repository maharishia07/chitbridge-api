'use strict';
/**
 * tests/crossing/screens.cjs — what each side SEES, at 1366 and 390. Runs on a test box that has the walk runner's Playwright (sit-in: ~/walk), one browser.
 * USE   echo '<codes json>' | node screens.cjs <name> <box>:<user_id>[:<chit_id>] ...
 * FLOW  sign in through the api → the session the sign-in screen would store → app.html → open the chit → ./out/screens/<name>-<n>-<width>.png + the page's words (.txt)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const topology = require('./lib/topology.cjs');
const client = require('./lib/client.cjs');
const secretLib = require('./lib/secret.cjs');

const DIR = path.join(__dirname, 'out', 'screens');

async function main([name, ...specs]) {
  const codes = JSON.parse(fs.readFileSync(0, 'utf8'));
  const topo = topology.load();
  fs.mkdirSync(DIR, { recursive: true });
  const browser = await chromium.launch();
  let n = 0;
  for (const spec of specs) {
    const [box, user_id, chit] = spec.split(':');
    const secret = new secretLib.Secret(secretLib.expand(codes[box][0], codes[box][1] || secretLib.DEFAULT_ZONE));
    const who = await client.signIn(topo, { key: user_id, user_id, installation: box }, secret);
    n += 1;
    for (const width of [1366, 390]) {
      const context = await browser.newContext({ baseURL: who.base, viewport: { width, height: width > 600 ? 900 : 844 } });
      await context.addInitScript((s) => {
        localStorage.setItem('cb_api_base', s.base);
        localStorage.setItem('cb_sess', JSON.stringify({ token: s.token, role: 'entity', name: s.user, entity: s.user }));
        localStorage.removeItem('cb_vp');
      }, { base: who.base, token: who.token, user: user_id });
      const page = await context.newPage();
      await page.goto('/app.html');
      await page.waitForTimeout(6000);
      if (chit) await page.evaluate((id) => window.openChitDetail(id), chit).catch((e) => console.log('open failed: ' + e.message));
      await page.waitForTimeout(6000);
      const stem = path.join(DIR, name + '-' + n + '-' + width);
      await page.screenshot({ path: stem + '.png' });
      fs.writeFileSync(stem + '.txt', await page.evaluate(() => document.body.innerText));
      console.log('shot ' + path.basename(stem));
      await context.close();
    }
  }
  await browser.close();
}

main(process.argv.slice(2)).catch((e) => {
  console.error('screens stopped: ' + e.message);
  process.exit(2);
});
