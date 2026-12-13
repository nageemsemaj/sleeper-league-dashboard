// Smoke test: loads index.html in a real browser against mocked Sleeper data and
// asserts the app renders without runtime errors.
//
// Why this exists: `node --check` validates syntax and cannot see an undefined
// variable. A missing `const callout=` shipped and broke every league load while
// every syntax check passed. Only executing the page catches that class of bug.
//
//   node test/smoke.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import * as F from './fixtures.mjs';
import { createRequire } from 'node:module';

// Playwright may be a local devDependency or installed globally; accept either.
async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch {}
  const req = createRequire(import.meta.url);
  for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright']) {
    try { return req(p).chromium; } catch {}
  }
  console.error('Playwright not found. Install it with:  npm i -D playwright');
  process.exit(1);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };

const results = [];
const check = (name, pass, detail = '') => { results.push({ name, pass, detail }); };

function serve() {
  return new Promise(resolve => {
    const srv = createServer(async (req, res) => {
      const path = req.url.split('?')[0];
      // Serve a no-op worker: registering the real one would cache across runs, and
      // 404ing it makes the browser log an error we'd then have to ignore.
      if (path === '/sw.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('/* no-op for tests */'); }
      try {
        const file = await readFile(join(ROOT, path === '/' ? 'index.html' : path.slice(1)));
        res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
        res.end(file);
      } catch { res.writeHead(404); res.end('nope'); }
    });
    srv.listen(0, () => resolve(srv));
  });
}

const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function mockApi(page) {
  // Chart.js comes from a CDN. Stub it so the test needs no network and never fails
  // for a reason that has nothing to do with this app.
  await page.route('**/cdn.jsdelivr.net/**', r => r.fulfill({
    status: 200, contentType: 'text/javascript',
    body: 'window.Chart=function(){return{destroy:function(){},update:function(){}}};'
  }));
  await page.route('**/api.fantasycalc.com/**', r => json(r, F.fantasyCalc));
  await page.route('**/api.sleeper.app/**', route => {
    const u = new URL(route.request().url()).pathname;
    let m;
    if (u.endsWith('/state/nfl')) return json(route, F.nflState);
    if (u.endsWith('/players/nfl')) return json(route, F.players);
    if ((m = u.match(/\/league\/(\d+)\/matchups\/(\d+)$/))) return json(route, F.matchups(+m[2]));
    if ((m = u.match(/\/league\/(\d+)\/transactions\/(\d+)$/))) return json(route, F.transactions(+m[2]));
    if (u.match(/\/league\/\d+\/rosters$/)) return json(route, F.rosters);
    if (u.match(/\/league\/\d+\/users$/)) return json(route, F.users);
    if (u.match(/\/league\/\d+\/traded_picks$/)) return json(route, F.tradedPicks);
    if (u.match(/\/league\/\d+\/drafts$/)) return json(route, F.drafts);
    if (u.match(/\/league\/\d+\/winners_bracket$/)) return json(route, F.winnersBracket);
    if (u.match(/\/league\/\d+\/losers_bracket$/)) return json(route, []);
    if (u.match(/\/draft\/[^/]+\/picks$/)) return json(route, F.draftPicks);
    if (u.match(/\/draft\/[^/]+$/)) return json(route, F.draft);
    if ((m = u.match(/\/league\/(\d+)$/))) return json(route, m[1] === F.PREV_LEAGUE_ID ? F.prevLeague : F.league);
    return json(route, {});
  });
}

const run = async () => {
  const chromium = await loadChromium();
  const srv = await serve();
  const port = srv.address().port;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // phone-sized on purpose
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await mockApi(page);
  await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' });

  await page.fill('#li', F.LEAGUE_ID);
  await page.click('button:has-text("Load League")');
  await page.waitForSelector('#dash:not(.hidden)', { timeout: 20000 });
  await page.waitForTimeout(600);

  // --- the assertion that would have caught the callout crash ---
  check('no runtime errors on load', errors.length === 0, errors.slice(0, 3).join(' | '));
  check('error banner is empty', (await page.textContent('#err'))?.trim() === '', await page.textContent('#err'));
  check('entry screen is hidden behind the dashboard', await page.isHidden('#entry'));

  // --- sections actually render content ---
  for (const [id, label] of [['sec-pulse', 'Pulse'], ['sec-snap', 'Snapshot'], ['sec-standings', 'Standings'],
                             ['sec-luck', 'Luck'], ['sec-eff', 'Efficiency'], ['sec-managers', 'Managers']]) {
    const txt = (await page.textContent('#' + id).catch(() => '')) || '';
    check(`${label} renders`, txt.trim().length > 40, txt.slice(0, 50));
  }

  // --- mobile: the key columns must survive the narrow-screen rule ---
  const luckCols = await page.$$eval('#sec-luck table thead th', ths => ths.filter(t => getComputedStyle(t).display !== 'none').map(t => t.textContent.trim()));
  check('Luck column visible on a phone', luckCols.includes('Luck'), 'visible: ' + luckCols.join(','));
  const effCols = await page.$$eval('#sec-eff table thead th', ths => ths.filter(t => getComputedStyle(t).display !== 'none').map(t => t.textContent.trim()));
  check('Efficiency column visible on a phone', effCols.includes('Efficiency'), 'visible: ' + effCols.join(','));

  // --- invariants ---
  const effRows = await page.$$eval('#sec-eff table tbody tr', rs => rs.map(r => [...r.children].map(c => c.textContent)));
  check('efficiency never exceeds 100%', effRows.every(r => (parseFloat(r[2]) || 0) <= 100.001), JSON.stringify(effRows[0] || []));

  const streakText = (await page.textContent('#sec-pulse').catch(() => '')) || '';
  const streakN = (streakText.match(/won (\d+) straight/) || [])[1];
  check('streak excludes the live week', !streakN || +streakN <= F.EXPECT.WEEKS_PLAYED, 'reported ' + streakN + ' with only ' + F.EXPECT.WEEKS_PLAYED + ' played');

  // --- other tabs must render too ---
  for (const [tab, sel, label] of [['Trades', '#sec-eval', 'Trade evaluator'], ['History', '#sec-champs', 'History']]) {
    await page.click(`button.tab:has-text("${tab}")`);
    await page.waitForTimeout(1200);
    const txt = (await page.textContent(sel).catch(() => '')) || '';
    check(`${label} tab renders`, txt.trim().length > 20, txt.slice(0, 50));
  }
  check('no runtime errors after visiting every tab', errors.length === 0, errors.slice(0, 3).join(' | '));

  await browser.close();
  srv.close();

  const failed = results.filter(r => !r.pass);
  for (const r of results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ' + r.detail}`);
  console.log(`\n  ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
};

run().catch(e => { console.error('smoke test crashed:', e); process.exit(1); });
