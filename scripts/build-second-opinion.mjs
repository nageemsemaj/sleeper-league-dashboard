#!/usr/bin/env node
// Builds data/second-opinion.json: a small second set of dynasty values, used only
// when someone asks for a second opinion on a trade. FantasyCalc stays the primary.
//
// Why this runs in CI rather than in the browser:
//   DynastyProcess keys its values by FantasyPros ID, so joining them to Sleeper
//   rosters needs db_playerids.csv, which is ~2.6MB of the entire player universe.
//   Pushing that to a phone on a button click is not a "light" feature. Here we do
//   the join once a week and commit roughly 15KB of the result.
//
// The other benefit: if DynastyProcess restructures a file, this fails loudly in CI
// instead of silently mis-pricing trades for users.
//
// Usage: node scripts/build-second-opinion.mjs [--out data/second-opinion.json]

import { writeFile, mkdir } from 'fs/promises';
import { dirname } from 'path';

const BASE = 'https://raw.githubusercontent.com/DynastyProcess/data/master/files/';
const OUT = (() => {
  const i = process.argv.indexOf('--out');
  return i > -1 ? process.argv[i + 1] : 'data/second-opinion.json';
})();

// DynastyProcess publishes this data "for the purpose of supporting apps and
// developers", which is why it's the second source rather than a scraped one.
const ATTRIBUTION = {
  name: 'DynastyProcess',
  url: 'https://github.com/DynastyProcess/data',
  method: 'FantasyPros expert consensus rankings run through a value curve'
};

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift().map(h => h.trim());
  return rows.filter(r => r.length === header.length)
             .map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

async function get(file) {
  const res = await fetch(BASE + file);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return parseCsv(await res.text());
}

const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// A pick's worth is read off the player value curve at its consensus rank. The curve
// is steep, so this is interpolated rather than snapped to the nearest player.
function makeCurve(players, ecrKey, valKey) {
  const pts = players
    .map(p => ({ ecr: num(p[ecrKey]), val: num(p[valKey]) }))
    .filter(p => p.ecr > 0 && p.val > 0)
    .sort((a, b) => a.ecr - b.ecr);
  if (pts.length < 10) throw new Error(`value curve for ${valKey} has only ${pts.length} points`);
  return ecr => {
    if (ecr <= pts[0].ecr) return pts[0].val;
    if (ecr >= pts[pts.length - 1].ecr) return pts[pts.length - 1].val;
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].ecr <= ecr) lo = mid; else hi = mid; }
    const span = pts[hi].ecr - pts[lo].ecr;
    const t = span === 0 ? 0 : (ecr - pts[lo].ecr) / span;
    return Math.round(pts[lo].val + t * (pts[hi].val - pts[lo].val));
  };
}

const ROUND_WORD = { '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5 };

// DynastyProcess labels picks three different ways depending on how far out the
// season is: pick-by-pick for the next draft, by tier for the one after, and by
// round only beyond that. All three collapse into our season/round/tier buckets.
function pickKeys(label, teams = 12) {
  let m = label.match(/^(\d{4})\s+Pick\s+(\d+)\.(\d+)$/);
  if (m) {
    const [, season, round, pick] = m;
    const per = Math.max(1, Math.round(teams / 3));
    const n = Number(pick);
    const tier = n <= per ? 'early' : n <= per * 2 ? 'mid' : 'late';
    return [`${season}-${Number(round)}-${tier}`];
  }
  m = label.match(/^(\d{4})\s+(Early|Mid|Late)\s+(1st|2nd|3rd|4th|5th)$/);
  if (m) return [`${m[1]}-${ROUND_WORD[m[3]]}-${m[2].toLowerCase()}`];
  // Round only: stands in for every tier of that round.
  m = label.match(/^(\d{4})\s+(1st|2nd|3rd|4th|5th)$/);
  if (m) return ['early', 'mid', 'late'].map(t => `${m[1]}-${ROUND_WORD[m[2]]}-${t}`);
  return [];
}

async function main() {
  console.log('Fetching DynastyProcess data...');
  const [players, picks, ids] = await Promise.all([
    get('values-players.csv'), get('values-picks.csv'), get('db_playerids.csv')
  ]);
  console.log(`  players ${players.length}  picks ${picks.length}  crosswalk ${ids.length}`);

  for (const [name, rows, cols] of [
    ['values-players.csv', players, ['player', 'value_1qb', 'value_2qb', 'fp_id', 'ecr_1qb', 'ecr_2qb']],
    ['values-picks.csv', picks, ['player', 'ecr_1qb', 'ecr_2qb']],
    ['db_playerids.csv', ids, ['fantasypros_id', 'sleeper_id']]
  ]) {
    const missing = cols.filter(c => !(c in rows[0]));
    if (missing.length) throw new Error(`${name} is missing columns: ${missing.join(', ')} (format changed?)`);
  }

  // Only the players DynastyProcess actually prices need a crosswalk entry.
  const wanted = new Set(players.map(p => String(p.fp_id)).filter(Boolean));
  const fpToSleeper = new Map();
  for (const r of ids) {
    const fp = String(r.fantasypros_id || '').trim();
    const sl = String(r.sleeper_id || '').trim();
    if (fp && sl && sl !== 'NA' && wanted.has(fp) && !fpToSleeper.has(fp)) fpToSleeper.set(fp, sl);
  }

  const out = {};
  let matched = 0;
  const unmatched = [];
  for (const p of players) {
    const sid = fpToSleeper.get(String(p.fp_id));
    const v1 = num(p.value_1qb), v2 = num(p.value_2qb);
    if (!sid) { unmatched.push(p.player); continue; }
    if (!(v1 > 0) || !(v2 > 0)) continue;
    out[sid] = [v1, v2];
    matched++;
  }

  const curve1 = makeCurve(players, 'ecr_1qb', 'value_1qb');
  const curve2 = makeCurve(players, 'ecr_2qb', 'value_2qb');
  const pickOut = {};
  const unparsed = [];
  for (const p of picks) {
    const keys = pickKeys(p.player);
    if (!keys.length) { unparsed.push(p.player); continue; }
    const e1 = num(p.ecr_1qb), e2 = num(p.ecr_2qb);
    if (e1 == null || e2 == null) continue;
    const v = [curve1(e1), curve2(e2)];
    // A pick-by-pick label is more specific than a round-only one, so average within
    // a bucket rather than letting the last row win.
    for (const k of keys) {
      if (!pickOut[k]) pickOut[k] = { sum: [0, 0], n: 0 };
      pickOut[k].sum[0] += v[0]; pickOut[k].sum[1] += v[1]; pickOut[k].n++;
    }
  }
  const picksFinal = {};
  for (const [k, { sum, n }] of Object.entries(pickOut)) {
    picksFinal[k] = [Math.round(sum[0] / n), Math.round(sum[1] / n)];
  }

  const scrapeDate = players[0]?.scrape_date || null;
  const doc = {
    generated: new Date().toISOString(),
    scrapeDate,
    source: ATTRIBUTION,
    counts: { players: matched, picks: Object.keys(picksFinal).length },
    players: out,
    picks: picksFinal
  };

  console.log(`  matched ${matched}/${players.length} players to Sleeper ids`);
  console.log(`  built ${Object.keys(picksFinal).length} pick buckets`);
  if (unmatched.length) console.log(`  no sleeper id for ${unmatched.length}: ${unmatched.slice(0, 8).join(', ')}${unmatched.length > 8 ? '...' : ''}`);
  if (unparsed.length) console.log(`  unparsed pick labels (${unparsed.length}): ${unparsed.slice(0, 5).join(', ')}`);

  // Guard rails: these are the shapes that would quietly produce wrong verdicts.
  if (matched < players.length * 0.8) throw new Error(`only ${matched}/${players.length} players matched; crosswalk or id column likely changed`);
  if (Object.keys(picksFinal).length < 12) throw new Error(`only ${Object.keys(picksFinal).length} pick buckets; label format likely changed`);
  if (unparsed.length > picks.length * 0.2) throw new Error(`${unparsed.length}/${picks.length} pick labels unparsed`);

  await mkdir(dirname(OUT), { recursive: true });
  const json = JSON.stringify(doc);
  await writeFile(OUT, json + '\n');
  console.log(`Wrote ${OUT} (${(json.length / 1024).toFixed(1)}KB, scraped ${scrapeDate})`);
}

main().catch(e => { console.error('BUILD FAILED:', e.message); process.exit(1); });
