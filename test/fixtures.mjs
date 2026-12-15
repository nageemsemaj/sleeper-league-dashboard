// Mocked Sleeper + FantasyCalc responses for the smoke test.
// Shapes mirror the real API payloads this app depends on.
export const LEAGUE_ID = '1000000000000000001';
// Same league with 'Extra Game Each Week Against League Median' turned on, so the
// suite can prove the two-games-a-week paths without a second fixture set.
export const MEDIAN_LEAGUE_ID = '1000000000000000009';
export const PREV_LEAGUE_ID = '1000000000000000000';
const TEAMS = 12;
const WEEKS_PLAYED = 3;
const LAST_REG = 14;        // playoff_week_start 15 means week 14 ends the regular season

const POS = ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'RB', 'WR', 'QB', 'TE'];
export const players = {};
for (let i = 1; i <= TEAMS * POS.length; i++) {
  players['p' + i] = {
    full_name: 'Player ' + i,
    position: POS[(i - 1) % POS.length],
    age: 22 + ((i * 7) % 12),
    active: true
  };
}

export const users = Array.from({ length: TEAMS }, (_, i) => ({
  user_id: 'u' + (i + 1),
  display_name: 'manager' + (i + 1),
  avatar: null,
  metadata: i % 3 === 0 ? { team_name: 'Team Name ' + (i + 1) } : {}
}));

// deterministic per-week scores so assertions are stable
const score = (roster, week) => 80 + ((roster * 13 + week * 29) % 55);

export const rosters = Array.from({ length: TEAMS }, (_, i) => {
  const rid = i + 1;
  const mine = Array.from({ length: POS.length }, (_, k) => 'p' + (i * POS.length + k + 1));
  let w = 0, l = 0;
  for (let wk = 1; wk <= WEEKS_PLAYED; wk++) {
    const opp = rid % 2 === 1 ? rid + 1 : rid - 1;
    if (score(rid, wk) > score(opp, wk)) w++; else l++;
  }
  return {
    roster_id: rid,
    owner_id: 'u' + rid,
    players: mine,
    starters: mine.slice(0, 6),
    taxi: rid === 1 ? [mine[9]] : null,
    reserve: null,
    metadata: rid === 1 ? { ['p_nick_' + mine[0]]: 'The Franchise' } : null,
    settings: {
      wins: w, losses: l, ties: 0,
      fpts: 300 + rid, fpts_decimal: 0,
      fpts_against: 290 + rid, fpts_against_decimal: 0,
      division: rid <= TEAMS / 2 ? 1 : 2
    }
  };
});

export function matchups(week) {
  if (week > LAST_REG) return [];
  if (week > WEEKS_PLAYED) {
    // The real API returns the PAIRINGS for an unplayed week with points 0, which is
    // what the playoff-odds model reads to learn the remaining schedule. Returning []
    // here (as this fixture used to) would have hidden the whole feature from the test.
    // Rotate the pairings so teams meet different opponents, like a real schedule.
    const ids = rosters.map(r => r.roster_id);
    const rot = ids.slice(1);
    const shift = (week - 1) % rot.length;
    const ord = [ids[0], ...rot.slice(shift), ...rot.slice(0, shift)];
    const mid = {};
    for (let i = 0; i < ord.length; i += 2) { mid[ord[i]] = i / 2 + 1; mid[ord[i + 1]] = i / 2 + 1; }
    return rosters.map(r => ({
      roster_id: r.roster_id, matchup_id: mid[r.roster_id], points: 0,
      starters: r.starters, players: r.players,
      starters_points: r.starters.map(() => 0), players_points: {}
    }));
  }
  return rosters.map(r => {
    const pts = score(r.roster_id, week);
    const pp = {};
    r.players.forEach((p, idx) => { pp[p] = Math.max(0, pts / 6 - idx * 1.5); });
    return {
      roster_id: r.roster_id,
      matchup_id: Math.ceil(r.roster_id / 2),
      points: pts,
      starters: r.starters,
      players: r.players,
      starters_points: r.starters.map(p => pp[p]),
      players_points: pp
    };
  });
}

// The median result for a week: above the midpoint of the middle two scores is an
// extra win, below an extra loss, exactly on it a tie.
export function medianResult(rid, wk) {
  const all = Array.from({ length: TEAMS }, (_, i) => score(i + 1, wk)).sort((a, b) => a - b);
  const m = (all[TEAMS / 2 - 1] + all[TEAMS / 2]) / 2;
  const mine = score(rid, wk);
  return mine > m ? 'w' : mine < m ? 'l' : 't';
}

// Rosters whose records carry BOTH results per week, exactly as Sleeper reports them.
export const medianRosters = rosters.map(r => {
  let w = 0, l = 0, t = 0;
  for (let wk = 1; wk <= WEEKS_PLAYED; wk++) {
    const res = medianResult(r.roster_id, wk);
    if (res === 'w') w++; else if (res === 'l') l++; else t++;
  }
  return { ...r, settings: { ...r.settings,
    wins: r.settings.wins + w, losses: r.settings.losses + l, ties: r.settings.ties + t } };
});

export const league = {
  league_id: LEAGUE_ID,
  name: 'Smoke Test Dynasty',
  season: String(new Date().getFullYear()),
  status: 'in_season',
  total_rosters: TEAMS,
  previous_league_id: PREV_LEAGUE_ID,
  roster_positions: ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX', 'SUPER_FLEX', 'BN', 'BN'],
  scoring_settings: { rec: 0.5 },
  metadata: { division_1: 'East', division_2: 'West' },
  settings: {
    type: 2, divisions: 2, playoff_teams: 6, draft_rounds: 4,
    waiver_budget: 100, disable_trades: 0, playoff_week_start: 15
  }
};

export const medianLeague = {
  ...league,
  league_id: MEDIAN_LEAGUE_ID,
  name: 'Smoke Test Median',
  previous_league_id: null,
  settings: { ...league.settings, league_average_match: 1 }
};

export const prevLeague = {
  ...league,
  league_id: PREV_LEAGUE_ID,
  season: String(new Date().getFullYear() - 1),
  status: 'complete',
  previous_league_id: null,
  metadata: { latest_league_winner_roster_id: '1' }
};

export function transactions(week) {
  if (week === 1) {
    return [
      { type: 'trade', status: 'complete', created: Date.now() - 9e6, leg: 1,
        roster_ids: [1, 2], adds: { p1: 2, p11: 1 }, drops: { p1: 1, p11: 2 },
        draft_picks: [{ season: String(new Date().getFullYear() + 1), round: 1, roster_id: 2, owner_id: 1, previous_owner_id: 2 }],
        waiver_budget: [] },
      { type: 'waiver', status: 'complete', created: Date.now() - 8e6, leg: 1,
        roster_ids: [3], adds: { p30: 3 }, drops: null, draft_picks: [],
        settings: { waiver_bid: 25 } }
    ];
  }
  return [];
}

export const tradedPicks = [
  { season: String(new Date().getFullYear() + 1), round: 1, roster_id: 2, previous_owner_id: 2, owner_id: 1 }
];

export const drafts = [{
  draft_id: 'd1', season: String(new Date().getFullYear()), status: 'complete',
  type: 'linear', settings: { teams: TEAMS, rounds: 4, player_type: 1 }
}];

export const draft = {
  draft_id: 'd1', season: String(new Date().getFullYear()), status: 'complete',
  type: 'linear', settings: { teams: TEAMS, rounds: 4, player_type: 1 },
  slot_to_roster_id: Object.fromEntries(Array.from({ length: TEAMS }, (_, i) => [String(i + 1), i + 1]))
};

export const draftPicks = Array.from({ length: TEAMS * 4 }, (_, i) => ({
  pick_no: i + 1,
  round: Math.floor(i / TEAMS) + 1,
  draft_slot: (i % TEAMS) + 1,
  roster_id: (i % TEAMS) + 1,
  player_id: 'p' + (i + 1)
}));

export const winnersBracket = [
  { r: 1, m: 1, t1: 1, t2: 4, w: 1, l: 4 },
  { r: 1, m: 2, t1: 2, t2: 3, w: 2, l: 3 },
  { r: 2, m: 3, t1: 1, t2: 2, w: 1, l: 2, p: 1 }
];

export const fantasyCalc = Object.keys(players).map((pid, i) => ({
  player: { sleeperId: pid, name: players[pid].full_name, position: players[pid].position },
  value: 9000 - i * 60
}));

// Second-opinion values, keyed by the same fixture player ids. Built so the suite can
// exercise all three outcomes: a trade both sources read the same way, one they split
// on, and one carrying an asset DynastyProcess doesn't price.
//
// FantasyCalc gives player i the value 9000 - i*60, so p1 > p2 > ... Here the first
// two players are deliberately INVERTED relative to that, which is what makes a
// split reachable.
export const secondOpinion = (() => {
  const ids = Object.keys(players);
  const out = {};
  ids.forEach((pid, i) => {
    // every id except the last two, so there is always an unpriced asset to test with
    if (i >= ids.length - 2) return;
    const base = 9000 - i * 60;
    out[pid] = i === 0 ? [3000, 3000] : [base, base];   // p1 is cheap to DynastyProcess
  });
  return {
    generated: new Date().toISOString(),
    scrapeDate: '2026-12-11',
    source: { name: 'DynastyProcess', url: 'https://github.com/DynastyProcess/data' },
    counts: { players: Object.keys(out).length, picks: 3 },
    players: out,
    picks: { '2026-1-early': [7000, 7400], '2026-1-mid': [5500, 5800], '2026-1-late': [4000, 4200] }
  };
})();
export const UNPRICED_IDS = Object.keys(players).slice(-2);

export const nflState = {
  week: WEEKS_PLAYED + 1,     // a LIVE week beyond what's been played
  season_type: 'regular',
  season: String(new Date().getFullYear())
};

export const EXPECT = { TEAMS, WEEKS_PLAYED, LAST_REG, PLAYOFF_SPOTS: 6 };
