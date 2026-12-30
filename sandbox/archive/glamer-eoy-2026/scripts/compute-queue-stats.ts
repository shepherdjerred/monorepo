import fs from "node:fs";
import path from "node:path";

const BASE = path.resolve(import.meta.dir, "..");
const DATA_DIR = path.join(BASE, "data");

const scout = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "scout-2026.json"), "utf8"));
const stats = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "computed-stats.json"), "utf8"));

const slugByAlias = new Map<string, string>();
const nameByAlias = new Map<string, string>();
for (const p of stats.people) {
  slugByAlias.set(p.displayName, p.slug);
  nameByAlias.set(p.displayName, p.displayName);
  for (const a of p.aliases || []) {
    slugByAlias.set(a, p.slug);
    nameByAlias.set(a, p.displayName);
  }
}

export type QueueBucket = "solo" | "flex" | "aram" | "arena" | "other";

function classifyBucket(r: any): QueueBucket {
  const qid = Number(r.queue_id);
  const q = String(r.queue || "").toLowerCase();
  const mode = String(r.game_mode || "").toLowerCase();
  if (qid === 440 || q === "flex") return "flex";
  if (qid === 420 || qid === 710 || qid === 700 || qid === 3100 || q === "solo" || q === "ranked 5s" || q === "clash" || q === "tournament") {
    return "solo";
  }
  if (qid === 450 || qid === 2400 || qid === 2450 || q.includes("aram") || mode === "aram" || mode === "kiwi" || mode === "kiwi_jade") {
    return "aram";
  }
  if (qid === 1700 || qid === 1740 || qid === 1750 || q === "arena" || mode === "cherry") {
    return "arena";
  }
  return "other";
}

const BUCKET_META: Record<QueueBucket, { label: string; short: string }> = {
  solo: { label: "Solo/Duo & Ranked", short: "Solo/Duo" },
  flex: { label: "Ranked Flex", short: "Flex" },
  aram: { label: "ARAM / Mayhem", short: "ARAM" },
  arena: { label: "Arena", short: "Arena" },
  other: { label: "Normals & Other", short: "Other" },
};

const ptDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function fmtDate(ts: any): string {
  if (ts && typeof ts === "object" && typeof ts.micros === "number") {
    return ptDateFmt.format(new Date(Math.floor(ts.micros / 1000)));
  }
  return String(ts || "").slice(0, 10);
}

// Group squadmates per match
const byMatchTeam = new Map<string, string[]>();
for (const r of scout.matches) {
  const k = `${r.match_id}::${r.team_id}`;
  let arr = byMatchTeam.get(k);
  if (!arr) { arr = []; byMatchTeam.set(k, arr); }
  if (!arr.includes(r.player_alias)) arr.push(r.player_alias);
}

function summarizeRows(rows: any[], bucket: QueueBucket) {
  const n = rows.length;
  if (n === 0) return null;
  let wins = 0, durSec = 0, deadSec = 0, kills = 0, deaths = 0, assists = 0;
  let qPings = 0, wards = 0, pentas = 0, quadras = 0, ffs = 0;
  let placementSum = 0, placementCount = 0, firstPlaces = 0;
  const byChamp = new Map<string, { games: number; wins: number; kills: number; deaths: number; assists: number }>();

  let bestGame = rows[0];
  let worstGame = rows[0];

  for (const r of rows) {
    if (r.win) wins++;
    const d = r.game_duration_seconds || 0;
    const dead = r.total_time_spent_dead || 0;
    durSec += d;
    if (bucket !== "arena" && dead <= d) deadSec += dead;
    kills += r.kills || 0;
    deaths += r.deaths || 0;
    assists += r.assists || 0;
    qPings += r.enemy_missing_pings || 0;
    wards += r.vision_wards_bought_in_game || 0;
    pentas += r.penta_kills || 0;
    quadras += r.quadra_kills || 0;
    if (r.surrendered) ffs++;
    if (typeof r.placement === "number" && r.placement > 0) {
      placementSum += r.placement;
      placementCount++;
      if (r.placement === 1) firstPlaces++;
    }
    const c = byChamp.get(r.champion_name) || { games: 0, wins: 0, kills: 0, deaths: 0, assists: 0 };
    c.games++;
    if (r.win) c.wins++;
    c.kills += r.kills || 0;
    c.deaths += r.deaths || 0;
    c.assists += r.assists || 0;
    byChamp.set(r.champion_name, c);

    if ((r.kills || 0) > (bestGame.kills || 0)) bestGame = r;
    if ((r.deaths || 0) > (worstGame.deaths || 0)) worstGame = r;
  }

  const champList = [...byChamp.entries()].map(([name, c]) => ({
    name,
    games: c.games,
    winRate: Math.round((c.wins / c.games) * 100),
    avgKills: Number((c.kills / c.games).toFixed(1)),
    avgDeaths: Number((c.deaths / c.games).toFixed(1)),
    avgAssists: Number((c.assists / c.games).toFixed(1)),
    kda: Number(((c.kills + c.assists) / Math.max(1, c.deaths)).toFixed(2)),
  }));
  const topChampions = [...champList].sort((a, b) => b.games - a.games).slice(0, 5);
  const minGames = Math.min(8, Math.max(4, Math.floor(n * 0.06)));
  const qual = champList.filter((c) => c.games >= minGames);
  const bestChamp = [...qual].sort((a, b) => b.winRate - a.winRate || b.games - a.games)[0] ?? null;
  const cursedChamp = [...qual].sort((a, b) => a.winRate - b.winRate || b.games - a.games)[0] ?? null;

  const fmtHighlight = (r: any) => ({
    champion: r.champion_name,
    kills: r.kills || 0,
    deaths: r.deaths || 0,
    assists: r.assists || 0,
    win: Boolean(r.win),
    date: fmtDate(r.game_start_at),
    durationMin: Math.round((r.game_duration_seconds || 0) / 60),
    damage: r.total_damage_dealt_to_champions || 0,
  });

  return {
    bucket,
    label: BUCKET_META[bucket].label,
    short: BUCKET_META[bucket].short,
    games: n,
    wins,
    losses: n - wins,
    winRate: Number(((wins / n) * 100).toFixed(1)),
    hours: Number((durSec / 3600).toFixed(1)),
    grayScreenHours: Number((deadSec / 3600).toFixed(1)),
    grayScreenPct: durSec > 0 ? Number(((deadSec / durSec) * 100).toFixed(1)) : 0,
    kda: Number(((kills + assists) / Math.max(1, deaths)).toFixed(2)),
    avgKills: Number((kills / n).toFixed(1)),
    avgDeaths: Number((deaths / n).toFixed(1)),
    avgAssists: Number((assists / n).toFixed(1)),
    questionPings: qPings,
    pingsPerGame: Number((qPings / n).toFixed(1)),
    controlWards: wards,
    pentas,
    quadras,
    surrenderRate: Number(((ffs / n) * 100).toFixed(1)),
    avgPlacement: placementCount > 0 ? Number((placementSum / placementCount).toFixed(2)) : null,
    firstPlaces,
    uniqueChampions: byChamp.size,
    topChampions,
    bestChamp,
    cursedChamp,
    bestGame: fmtHighlight(bestGame),
    worstGame: fmtHighlight(worstGame),
  };
}

// Compute Ranked-only (Solo/Duo + Flex) Pocket/Cursed Picks and Squad Synergy!
function computeRankedSummary(rows: any[], myAliasSet: Set<string>) {
  const ranked = rows.filter((r) => {
    const b = classifyBucket(r);
    return b === "solo" || b === "flex";
  });
  if (ranked.length === 0) return null;

  const byChamp = new Map<string, { games: number; wins: number; kills: number; deaths: number; assists: number }>();
  const byTeammate = new Map<string, { games: number; wins: number }>();
  let squadGames = 0;

  for (const r of ranked) {
    const c = byChamp.get(r.champion_name) || { games: 0, wins: 0, kills: 0, deaths: 0, assists: 0 };
    c.games++;
    if (r.win) c.wins++;
    c.kills += r.kills || 0;
    c.deaths += r.deaths || 0;
    c.assists += r.assists || 0;
    byChamp.set(r.champion_name, c);

    const team = byMatchTeam.get(`${r.match_id}::${r.team_id}`) || [];
    const friends = team.filter((a) => !myAliasSet.has(a));
    if (friends.length > 0) {
      squadGames++;
      for (const f of friends) {
        const t = byTeammate.get(f) || { games: 0, wins: 0 };
        t.games++;
        if (r.win) t.wins++;
        byTeammate.set(f, t);
      }
    }
  }

  const champs = [...byChamp.entries()].map(([name, c]) => ({
    name,
    games: c.games,
    winRate: Math.round((c.wins / c.games) * 100),
    kda: Number(((c.kills + c.assists) / Math.max(1, c.deaths)).toFixed(2)),
  }));
  const minChamp = Math.min(8, Math.max(4, Math.floor(ranked.length * 0.04)));
  const qualChamps = champs.filter((c) => c.games >= minChamp);
  const pocketPick = [...qualChamps].sort((a, b) => b.winRate - a.winRate || b.games - a.games)[0] ?? null;
  const cursedPick = [...qualChamps].sort((a, b) => a.winRate - b.winRate || b.games - a.games)[0] ?? null;

  const teammates = [...byTeammate.entries()].map(([alias, t]) => ({
    name: nameByAlias.get(alias) || alias,
    slug: slugByAlias.get(alias) || null,
    games: t.games,
    wins: t.wins,
    winRate: Math.round((t.wins / t.games) * 100),
  }));
  const topSquadmates = [...teammates].sort((a, b) => b.games - a.games).slice(0, 5);
  const qualDuo = teammates.filter((t) => t.games >= 8);
  const bestSynergy = [...qualDuo].sort((a, b) => b.winRate - a.winRate || b.games - a.games)[0] ?? null;
  const cursedDuo = [...qualDuo].sort((a, b) => a.winRate - b.winRate || b.games - a.games)[0] ?? null;

  return {
    totalRankedGames: ranked.length,
    squadGamesPct: Math.round((squadGames / ranked.length) * 100),
    pocketPick,
    cursedPick,
    topSquadmates,
    bestSynergy,
    cursedDuo,
  };
}

// Per-person bucketed stats + Ranked summary
const perPerson: Record<string, Record<string, any>> = {};
const rankedByPerson: Record<string, any> = {};
const rowsBySlug = new Map<string, any[]>();
for (const r of scout.matches) {
  const slug = slugByAlias.get(r.player_alias);
  if (!slug) continue;
  let arr = rowsBySlug.get(slug);
  if (!arr) { arr = []; rowsBySlug.set(slug, arr); }
  arr.push(r);
}

const BUCKET_ORDER: QueueBucket[] = ["solo", "flex", "aram", "arena", "other"];

for (const p of stats.people) {
  if (!p.hasLol) continue;
  const all = rowsBySlug.get(p.slug) || [];
  const byB: Record<string, any> = {};
  for (const b of BUCKET_ORDER) {
    const sub = all.filter((r) => classifyBucket(r) === b);
    const sum = summarizeRows(sub, b);
    if (sum) byB[b] = sum;
  }
  perPerson[p.slug] = byB;
  const aliasSet = new Set([p.displayName, ...(p.aliases || [])]);
  rankedByPerson[p.slug] = computeRankedSummary(all, aliasSet);
}

// Queue-separated Server Hall of Madness records
function buildRecordsForBucket(rows: any[], bucket: QueueBucket) {
  if (rows.length === 0) return [];
  const fmt = (r: any) => ({
    player: nameByAlias.get(r.player_alias) || r.player_alias,
    slug: slugByAlias.get(r.player_alias) || null,
    champion: r.champion_name,
    kills: r.kills || 0,
    deaths: r.deaths || 0,
    assists: r.assists || 0,
    win: Boolean(r.win),
    date: fmtDate(r.game_start_at),
    durationMin: Number(((r.game_duration_seconds || 0) / 60).toFixed(1)),
    damage: r.total_damage_dealt_to_champions || 0,
    deadMin: Number(((r.total_time_spent_dead || 0) / 60).toFixed(1)),
    validDead: (r.game_duration_seconds || 0) > 0 && (r.total_time_spent_dead || 0) <= (r.game_duration_seconds || 0) * 0.65,
    pings: r.enemy_missing_pings || 0,
    wards: r.vision_wards_bought_in_game || 0,
    squadmates: (byMatchTeam.get(`${r.match_id}::${r.team_id}`) || [])
      .filter((a) => a !== r.player_alias)
      .map((a) => nameByAlias.get(a) || a),
  });
  const sq = (arr: string[]) => (arr.length ? `w/ ${arr.slice(0, 4).join(", ")}` : "Solo");
  const list = rows.map(fmt);
  const out: any[] = [];
  const push = (label: string, tone: string, g: ReturnType<typeof fmt> | undefined, stat: string) => {
    if (!g) return;
    out.push({ bucket, label, tone, player: g.player, slug: g.slug, stat, meta: `${g.date} • ${sq(g.squadmates)}` });
  };

  const longest = [...list].sort((a, b) => b.durationMin - a.durationMin)[0];
  push("Longest Marathon", "neutral", longest, `${longest!.durationMin} min · ${longest!.kills}/${longest!.deaths}/${longest!.assists} ${longest!.champion} (${longest!.win ? "W" : "L"})`);
  const topK = [...list].sort((a, b) => b.kills - a.kills)[0];
  push("Most Kills in 1 Game", "glory", topK, `${topK!.kills}/${topK!.deaths}/${topK!.assists} on ${topK!.champion} (${topK!.win ? "W" : "L"})`);
  const topD = [...list].sort((a, b) => b.deaths - a.deaths)[0];
  push("Most Deaths in 1 Game", "roast", topD, `${topD!.kills}/${topD!.deaths}/${topD!.assists} on ${topD!.champion} (${topD!.win ? "still WON" : "L"})`);
  const topDmg = [...list].sort((a, b) => b.damage - a.damage)[0];
  push("Biggest Damage Nuke", "glory", topDmg, `${topDmg!.damage.toLocaleString()} dmg on ${topDmg!.champion}`);
  const topP = [...list].sort((a, b) => b.pings - a.pings)[0];
  if (topP && topP.pings > 0) push("“?” Ping Meltdown", "roast", topP, `${topP.pings} “?” pings in one ${topP.champion} game`);
  if (bucket === "solo" || bucket === "flex") {
    const topW = [...list].sort((a, b) => b.wards - a.wards)[0];
    if (topW && topW.wards > 0) push("Most Control Wards", "neutral", topW, `${topW.wards} control wards (${(topW.wards * 75).toLocaleString()}g) on ${topW.champion}`);
    const topDead = list.filter((g) => g.validDead).sort((a, b) => b.deadMin - a.deadMin)[0];
    if (topDead) push("Longest Gray Screen", "roast", topDead, `${topDead.deadMin}m dead out of ${topDead.durationMin}m (${topDead.champion})`);
    const pac = list.filter((g) => g.win && g.kills === 0 && g.durationMin >= 18).sort((a, b) => b.deaths - a.deaths)[0];
    if (pac) push("Pacifist Carry-Me Win", "roast", pac, `0/${pac.deaths}/${pac.assists} WIN on ${pac.champion}`);
  }
  return out;
}

const serverMadnessByBucket: Record<string, any[]> = {};
for (const b of ["solo", "flex", "aram", "arena"] as QueueBucket[]) {
  serverMadnessByBucket[b] = buildRecordsForBucket(
    scout.matches.filter((r: any) => classifyBucket(r) === b),
    b,
  );
}

const globalByBucket: Record<string, { label: string; rows: number; uniqueMatches: number }> = {};
for (const b of BUCKET_ORDER) {
  const sub = scout.matches.filter((r: any) => classifyBucket(r) === b);
  globalByBucket[b] = {
    label: BUCKET_META[b].label,
    rows: sub.length,
    uniqueMatches: new Set(sub.map((r: any) => r.match_id)).size,
  };
}

fs.writeFileSync(
  path.join(DATA_DIR, "queue-stats.json"),
  JSON.stringify({ globalByBucket, perPerson, rankedByPerson, serverMadnessByBucket }, null, 2),
);
console.log("Wrote queue-stats.json with Ranked-only picks & duos.");
console.log("Jerred Ranked:", JSON.stringify(rankedByPerson.jerred));
