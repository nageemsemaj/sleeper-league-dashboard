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

// Returns the list of FantasyCalc request URLs, so the caller can assert on what we
// actually asked for.
async function mockApi(page) {
  // Chart.js comes from a CDN. Stub it so the test needs no network and never fails
  // for a reason that has nothing to do with this app.
  await page.route('**/cdn.jsdelivr.net/**', r => r.fulfill({
    status: 200, contentType: 'text/javascript',
    body: 'window.Chart=function(){return{destroy:function(){},update:function(){}}};'
  }));
  // Record what we actually ask FantasyCalc for. The values are only as right as the
  // league description we send, and that used to be hardcoded.
  // The repo's real second-opinion.json is keyed by real Sleeper ids, which the
  // fixture players are not, so serve the fixture's own copy instead.
  await page.route('**/data/second-opinion.json', r => json(r, F.secondOpinion));
  const fcRequests = [];
  await page.route('**/api.fantasycalc.com/**', r => { fcRequests.push(r.request().url()); return json(r, F.fantasyCalc); });
  await page.route('**/api.sleeper.app/**', route => {
    const u = new URL(route.request().url()).pathname;
    let m;
    if (u.endsWith('/state/nfl')) return json(route, F.nflState);
    if (u.endsWith('/players/nfl')) return json(route, F.players);
    if ((m = u.match(/\/league\/(\d+)\/matchups\/(\d+)$/))) return json(route, F.matchups(+m[2]));
    // Only the league under test has these trades. Serving them for the previous
    // league too would replay the same pick hops and double every chain.
    if ((m = u.match(/\/league\/(\d+)\/transactions\/(\d+)$/))) return json(route, m[1] === F.PREV_LEAGUE_ID ? [] : F.transactions(+m[2]));
    if ((m = u.match(/\/league\/(\d+)\/rosters$/))) return json(route, m[1] === F.MEDIAN_LEAGUE_ID ? F.medianRosters : F.rosters);
    if (u.match(/\/league\/\d+\/users$/)) return json(route, F.users);
    if (u.match(/\/league\/\d+\/traded_picks$/)) return json(route, F.tradedPicks);
    if (u.match(/\/league\/\d+\/drafts$/)) return json(route, F.drafts);
    if (u.match(/\/league\/\d+\/winners_bracket$/)) return json(route, F.winnersBracket);
    if (u.match(/\/league\/\d+\/losers_bracket$/)) return json(route, []);
    if (u.match(/\/draft\/[^/]+\/picks$/)) return json(route, F.draftPicks);
    if (u.match(/\/draft\/[^/]+$/)) return json(route, F.draft);
    if ((m = u.match(/\/league\/(\d+)$/))) return json(route, m[1] === F.PREV_LEAGUE_ID ? F.prevLeague : m[1] === F.MEDIAN_LEAGUE_ID ? F.medianLeague : F.league);
    return json(route, {});
  });
  return fcRequests;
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

  const fcRequests = await mockApi(page);
  const pageUrl = `http://127.0.0.1:${port}/index.html`;
  await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });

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

  // --- playoff odds: the percentages are a model, the tags are arithmetic ---
  const poVisible = await page.isVisible('#sec-playoffs');
  check('Playoff Odds section renders', poVisible, 'section hidden with ' + (F.EXPECT.LAST_REG - F.EXPECT.WEEKS_PLAYED) + ' weeks still to play');
  if (poVisible) {
    const poRows = await page.$$eval('#sec-playoffs table tbody tr', rs => rs.map(r => [...r.children].map(c => c.textContent.trim())));
    check('every team gets a row', poRows.length === F.EXPECT.TEAMS, 'got ' + poRows.length);
    // Exactly N teams make the playoffs in every simulated season, so the odds across
    // the league must total N x 100. A drift here means the seeding logic is wrong.
    const sum = poRows.reduce((a, r) => a + (parseFloat((r[3].match(/(\d+(?:\.\d+)?)%/) || [])[1]) || (/>99/.test(r[3]) ? 100 : 0)), 0);
    check('odds sum to the number of playoff spots', Math.abs(sum - F.EXPECT.PLAYOFF_SPOTS * 100) < 6, 'summed to ' + sum.toFixed(1) + '%, expected ~' + F.EXPECT.PLAYOFF_SPOTS * 100);
    const tags = poRows.map(r => r[4]);
    check('every row carries a status tag', tags.every(t => ['Clinched', 'Eliminated', 'Must win', 'In the hunt'].includes(t)), JSON.stringify(tags));
    // Week 3 of 14: nothing can possibly be decided yet. If the exact arithmetic ever
    // starts calling a race this early, it is wrong, not merely optimistic.
    check('nothing is clinched or eliminated in week 3', !tags.some(t => t === 'Clinched' || t === 'Eliminated'), JSON.stringify(tags));
    const poCols = await page.$$eval('#sec-playoffs table thead th', ths => ths.filter(t => getComputedStyle(t).display !== 'none').map(t => t.textContent.trim()));
    check('Odds and Status survive on a phone', poCols.includes('Odds') && poCols.includes('Status'), 'visible: ' + poCols.join(','));
    const poTxt = (await page.textContent('#sec-playoffs')) || '';
    // The Status tag is the point of the table, and a column that needs a sideways
    // drag to reach is a column most people never see.
    const fit = await page.evaluate(() => {
      const t = document.querySelector('#sec-playoffs table.st');
      return { table: t.scrollWidth, card: t.closest('.card').clientWidth };
    });
    check('the table fits a phone without sideways scrolling', fit.table <= fit.card + 1, `table ${fit.table}px in a ${fit.card}px card`);
    check('the divisional assumption is stated on screen', /divisions/.test(poTxt) && /top \d+ overall/.test(poTxt), poTxt.slice(0, 120));
    check('the tiebreaker is stated on screen', /wins, then points for/.test(poTxt), poTxt.slice(0, 120));
  }

  // --- value requests must describe THIS league, not a hardcoded one ---
  const fcParams = u => Object.fromEntries(new URL(u).searchParams);
  check('values were requested from FantasyCalc', fcRequests.length > 0, 'no request was made');
  if (fcRequests.length) {
    const q = fcParams(fcRequests[fcRequests.length - 1]);
    const rp = F.league.roster_positions || [];
    // The fixture roster carries a SUPER_FLEX slot, which is how Sleeper spells it.
    const expectSF = rp.includes('SUPER_FLEX') || rp.includes('SF') || rp.filter(p => p === 'QB').length > 1;
    check('a SUPER_FLEX slot is read as superflex', expectSF && (await page.textContent('#league-format-row')).includes('Superflex'), 'format row: ' + (await page.textContent('#league-format-row')).trim());
    check('numTeams matches the league', Number(q.numTeams) === F.EXPECT.TEAMS, `asked for numTeams=${q.numTeams}, league has ${F.EXPECT.TEAMS}`);
    check('ppr matches the league scoring', Number(q.ppr) === F.league.scoring_settings.rec, `asked for ppr=${q.ppr}, league is ${F.league.scoring_settings.rec}`);
    check('numQbs matches the detected format', Number(q.numQbs) === (expectSF ? 2 : 1), `asked for numQbs=${q.numQbs}, league is ${expectSF ? 'superflex' : '1QB'}`);
  }

  // Switching the QB format changes which values are correct, so it has to go back to
  // the API. Previously it only re-applied a local multiplier to QBs, leaving every
  // other position priced for the wrong format.
  // The buttons live in the collapsed value-settings panel, so drive the handler
  // directly rather than depending on that panel being open.
  const before = fcRequests.length;
  await page.evaluate(() => setSFFormat('1qb'));
  await page.waitForTimeout(800);
  check('switching to 1QB refetches values', fcRequests.length > before, 'no new request: the format switch only re-multiplied locally');
  if (fcRequests.length > before) {
    const q2 = fcParams(fcRequests[fcRequests.length - 1]);
    check('the refetch asks for 1QB values', Number(q2.numQbs) === 1, `asked for numQbs=${q2.numQbs}`);
  }
  const basis = (await page.textContent('#value-basis')) || '';
  check('the screen states which format the values are priced for', /1QB/.test(basis) && new RegExp(String(F.EXPECT.TEAMS)).test(basis), basis.trim());

  // --- median leagues: two results a week must not be read as two weeks ---
  // Every bug this guards against was live at once: the odds section vanished, luck
  // read roughly double, and the streak counted the in-progress week again.
  await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
  await page.fill('#li', F.MEDIAN_LEAGUE_ID);
  await page.click('button:has-text("Load League")');
  await page.waitForSelector('#dash:not(.hidden)', { timeout: 20000 });
  await page.waitForTimeout(400);

  const medRoster = F.medianRosters[0].settings;
  const medGames = medRoster.wins + medRoster.losses + medRoster.ties;
  check('fixture really is a median league', medGames === F.EXPECT.WEEKS_PLAYED * 2, `${medGames} games over ${F.EXPECT.WEEKS_PLAYED} weeks`);

  const fmt = (await page.textContent('#league-format-row')) || '';
  check('median badge appears in the format row', /Median game/.test(fmt), fmt.trim());

  check('playoff odds still render in a median league', await page.isVisible('#sec-playoffs'), 'section hid itself: the week counter read games as weeks');
  const medOddsTxt = (await page.textContent('#sec-playoffs')) || '';
  check('the odds explain the median game', /league median/.test(medOddsTxt), medOddsTxt.slice(0, 160));
  // The sharpest probe for the week-counter bug. Reading the record as weeks makes
  // this count start from week 7 instead of week 4, so the banner undercounts. Late
  // in a real season the same error pushes it past the end and hides the section.
  const medWeeksLeft = parseInt((medOddsTxt.match(/(\d+)\s+weeks? left/) || [])[1]);
  check('weeks remaining counts weeks, not results', medWeeksLeft === F.EXPECT.LAST_REG - F.EXPECT.WEEKS_PLAYED, `banner said ${medWeeksLeft}, expected ${F.EXPECT.LAST_REG - F.EXPECT.WEEKS_PLAYED}`);
  // Two results a week means twice the games left to play.
  const medGamesLeft = parseInt((medOddsTxt.match(/(\d+)\s+head-to-head/) || [])[1]);
  check('head-to-head games left is one per team pair per week', medGamesLeft === (F.EXPECT.LAST_REG - F.EXPECT.WEEKS_PLAYED) * F.EXPECT.TEAMS / 2, `banner said ${medGamesLeft}`);

  // Luck is a head-to-head measure. The median game has no opponent draw in it, so
  // folding it in used to show every above-median team as wildly lucky.
  const medLuck = await page.$$eval('#sec-luck tbody tr', rs => rs.map(r => {
    const main = r.children[2].querySelector('.cell-main');
    const val = r.children[3].querySelector('.cell-main');
    return { rec: main ? main.textContent.trim() : '', luck: parseFloat((val ? val.textContent : '').replace('+', '')) };
  }));
  check('luck table renders in a median league', medLuck.length === F.EXPECT.TEAMS, 'got ' + medLuck.length);
  const medRecGames = medLuck.map(r => r.rec.split('-').reduce((a, b) => a + (parseInt(b) || 0), 0));
  check('luck shows the head-to-head record, not the doubled one', medRecGames.every(g => g === F.EXPECT.WEEKS_PLAYED), 'games per row: ' + medRecGames.join(','));
  const medMaxLuck = Math.max(...medLuck.map(r => Math.abs(r.luck)));
  check('luck stays within what the weeks allow', medMaxLuck <= F.EXPECT.WEEKS_PLAYED, `biggest swing ${medMaxLuck} over ${F.EXPECT.WEEKS_PLAYED} weeks`);
  const medLuckTxt = (await page.textContent('#sec-luck')) || '';
  check('the luck section says it is head-to-head only', /head-to-head half only/.test(medLuckTxt), medLuckTxt.slice(0, 160));

  const medStreaks = await page.$$eval('#sec-standings tbody tr', rs => rs.map(r => r.textContent));
  const medStreakNums = (medStreaks.join(' ').match(/[WL](\d+)/g) || []).map(x => parseInt(x.slice(1)));
  check('streak never exceeds weeks played in a median league', medStreakNums.every(n => n <= F.EXPECT.WEEKS_PLAYED), 'streaks: ' + medStreakNums.join(','));

  // back to the normal league for anything after this
  await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
  await page.fill('#li', F.LEAGUE_ID);
  await page.click('button:has-text("Load League")');
  await page.waitForSelector('#dash:not(.hidden)', { timeout: 20000 });
  await page.waitForTimeout(300);

  // --- second opinion: opt-in, and honest about what it can't price ---
  const ids = Object.keys(F.players);
  const evalTrade = (aId, bId) => page.evaluate(([a, b]) => {
    clearEvaluator();
    addEvalPlayer('a', 'A side player', a, 0);
    addEvalPlayer('b', 'B side player', b, 0);
    evaluateTrade();
  }, [aId, bId]);

  await page.evaluate(() => switchTab('trades'));
  await page.waitForTimeout(300);
  await evalTrade(ids[2], ids[4]);
  check('the grade box offers a second opinion', await page.isVisible('#so-cta button'), 'no CTA rendered');
  check('nothing is fetched until it is asked for', await page.evaluate(() => secondOpinion === null), 'the file loaded without being asked');

  // Same winner from both sources.
  await page.click('#so-cta button');
  await page.waitForSelector('.so-tag', { timeout: 5000 });
  let soTxt = await page.textContent('#so-cta');
  check('agreement is reported when both sources pick the same side', /Sources agree/.test(soTxt), soTxt.trim());

  // The numbers stay behind a toggle, so the resting state is just the badge.
  check('numbers are hidden until asked for', !(await page.isVisible('#so-detail')), 'detail was open by default');
  await page.click('#so-toggle');
  check('the toggle reveals both sources', await page.isVisible('#so-detail'), 'detail did not open');
  const rows = await page.$$eval('#so-detail tbody tr', rs => rs.map(r => [...r.children].map(c => c.textContent.trim())));
  check('both totals are shown side by side', rows.length === 2 && rows.every(r => r.length === 3), JSON.stringify(rows));

  // p1 is deliberately cheap to DynastyProcess, so the two sources must disagree.
  await evalTrade(ids[0], ids[1]);
  await page.click('#so-cta button');
  await page.waitForSelector('.so-tag', { timeout: 5000 });
  soTxt = await page.textContent('#so-cta');
  check('disagreement is reported, not smoothed over', /Sources split/.test(soTxt), soTxt.trim());

  // An asset the second source doesn't price must never be silently counted as zero.
  await evalTrade(F.UNPRICED_IDS[0], ids[3]);
  await page.click('#so-cta button');
  await page.waitForSelector('.so-tag', { timeout: 5000 });
  soTxt = await page.textContent('#so-cta');
  check('an unpriced asset is admitted rather than scored as zero', /Can't say|doesn't price/.test(soTxt), soTxt.trim());

  // Both sources are credited with a working link, not just named. The second source
  // is doing real work in the verdict, so it gets the same visibility as the first.
  const links = await page.$$eval('a[href]', as => as.map(a => a.getAttribute('href')));
  check('FantasyCalc is linked', links.some(h => /fantasycalc\.com/.test(h)), links.join(' '));
  check('DynastyProcess is linked', links.some(h => /DynastyProcess/i.test(h)), links.join(' '));
  const dpLinks = await page.$$eval('a[href*="DynastyProcess"]', as => as.map(a => ({ text: a.textContent.trim(), rel: a.getAttribute('rel'), target: a.getAttribute('target') })));
  check('the DynastyProcess link is labelled and safe to open', dpLinks.length > 0 && dpLinks.every(l => l.text && /noopener/.test(l.rel || '') && l.target === '_blank'), JSON.stringify(dpLinks));
  // The credit sits next to the FantasyCalc one, so it is visible without opening a trade.
  const credits = await page.$$eval('.value-settings-sub', ds => ds.map(d => d.textContent.trim()));
  check('the second source is credited outside the trade panel', credits.some(c => /DynastyProcess/.test(c)), credits.join(' | '));

  // --- pick journey: a pick's chain of custody, rebuilt from trades ---
  await page.evaluate(() => switchTab('trades'));
  await page.waitForTimeout(300);
  const J = F.JOURNEY_PICK;
  const openJourney = (pick) => page.evaluate(p => openPickJourney(p.season, p.round, p.orig), pick);

  await openJourney(J);
  await page.waitForSelector('#pj-ov:not(.hidden) .pj-track, #pj-ov:not(.hidden) .pj-empty', { timeout: 15000 });
  const hops = await page.$$eval('#pj-ov .pj-hop:not(.pj-last)', hs => hs.length);
  // Three real trades move this pick; a fourth row has the same roster on both sides,
  // which Sleeper emits as bookkeeping and which must not be shown as a hop.
  check('every real hop is shown, and the no-op row is not', hops === J.hops, `showed ${hops} hops, expected ${J.hops}`);
  const jTxt = (await page.textContent('#pj-ov')) || '';
  check('the chain is ordered oldest first', /week 1[\s\S]*week 4[\s\S]*week 6/.test(jTxt), jTxt.replace(/\s+/g, ' ').slice(0, 220));
  check('the original owner is named', /Originally/.test(jTxt), jTxt.slice(0, 120));
  check('the hop count is stated', new RegExp(`${J.hops} hops`).test(jTxt), jTxt.slice(0, 160));
  // The trail ends where Sleeper says the pick sits, so no warning is due.
  check('a complete chain is not flagged as missing a trade', !/don't account for/.test(jTxt), jTxt.replace(/\s+/g, ' ').slice(0, 220));
  check('what else was in the trade is shown', /with |for /.test(jTxt), jTxt.replace(/\s+/g, ' ').slice(0, 220));

  await page.click('#pj-ov .mcl');
  check('the journey closes', await page.isHidden('#pj-ov'), 'overlay stayed open');

  // A trail that stops short of Sleeper's current owner means a trade we cannot see.
  // Saying so is the point; a confident wrong chain would be worse than none.
  await openJourney(F.MISMATCH_PICK);
  await page.waitForSelector('#pj-ov:not(.hidden) .pj-track', { timeout: 15000 });
  const mTxt = (await page.textContent('#pj-ov')) || '';
  check('an incomplete chain says so instead of guessing', /don't account for|incomplete/.test(mTxt), mTxt.replace(/\s+/g, ' ').slice(0, 260));
  // The timeline must not assert a current holder the trail can't support while the
  // warning underneath names a different one.
  check('it does not claim a holder it cannot support', /Last seen with/.test(mTxt) && !/Held by/.test(mTxt), mTxt.replace(/\s+/g, ' ').slice(0, 260));
  await page.click('#pj-ov .mcl');

  // Pick rows in trade cards are the way in, and must work without a mouse.
  const pjRows = await page.$$eval('.pj-clickable', rs => rs.map(r => ({ role: r.getAttribute('role'), tab: r.getAttribute('tabindex') })));
  check('pick rows are an entry point', pjRows.length > 0, 'no tappable pick rows rendered');
  check('pick rows are reachable by keyboard', pjRows.every(r => r.role === 'button' && r.tab === '0'), JSON.stringify(pjRows.slice(0, 3)));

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
