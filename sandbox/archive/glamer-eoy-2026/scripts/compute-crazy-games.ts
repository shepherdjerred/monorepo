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

function cleanQueue(q: string | null, mode: string | null): string {
  const m: Record<string, string> = {
    solo: "Ranked Solo/Duo",
    flex: "Ranked Flex",
    aram: "ARAM",
    arena: "Arena",
    swiftplay: "Swiftplay",
    draft: "Normal Draft",
    "draft pick": "Normal Draft",
    quickplay: "Quickplay",
    clash: "Clash",
    "aram clash": "ARAM Clash",
    custom: "Custom",
    urf: "URF",
    arurf: "ARURF",
    brawl: "Brawl",
    "aram mayhem": "ARAM Mayhem",
  };
  return (q && m[q.toLowerCase()]) || q || mode || "Other";
}

// Group squadmates by match_id + team_id
const byMatchTeam = new Map<string, string[]>();
for (const r of scout.matches) {
  const k = `${r.match_id}::${r.team_id}`;
  let arr = byMatchTeam.get(k);
  if (!arr) {
    arr = [];
    byMatchTeam.set(k, arr);
  }
  if (!arr.includes(r.player_alias)) arr.push(r.player_alias);
}

type FormattedGame = {
  matchId: string;
  player: string;
  slug: string | null;
  champion: string;
  kills: number;
  deaths: number;
  assists: number;
  win: boolean;
  queue: string;
  date: string;
  durationMin: number;
  damage: number;
  deadMin: number;
  validDeadTime: boolean;
  questionPings: number;
  controlWards: number;
  ccSec: number;
  pentas: number;
  quadras: number;
  squadmates: string[];
};

const allGames: FormattedGame[] = scout.matches.map((r: any) => {
  const dur = r.game_duration_seconds || 0;
  const dead = r.total_time_spent_dead || 0;
  return {
    matchId: r.match_id,
    player: nameByAlias.get(r.player_alias) || r.player_alias,
    slug: slugByAlias.get(r.player_alias) || null,
    champion: r.champion_name,
    kills: r.kills || 0,
    deaths: r.deaths || 0,
    assists: r.assists || 0,
    win: Boolean(r.win),
    queue: cleanQueue(r.queue, r.game_mode),
    date: fmtDate(r.game_start_at),
    durationMin: Number((dur / 60).toFixed(1)),
    damage: r.total_damage_dealt_to_champions || 0,
    deadMin: Number((dead / 60).toFixed(1)),
    validDeadTime:
      dur > 0 &&
      dead <= dur * 0.65 &&
      !["Arena", "ARAM Mayhem"].includes(cleanQueue(r.queue, r.game_mode)),
    questionPings: r.enemy_missing_pings || 0,
    controlWards: r.vision_wards_bought_in_game || 0,
    ccSec: r.time_ccing_others || 0,
    pentas: r.penta_kills || 0,
    quadras: r.quadra_kills || 0,
    squadmates: (byMatchTeam.get(`${r.match_id}::${r.team_id}`) || [])
      .filter((a) => a !== r.player_alias)
      .map((a) => nameByAlias.get(a) || a),
  };
});

// Group by slug
const gamesBySlug = new Map<string, FormattedGame[]>();
for (const g of allGames) {
  if (!g.slug) continue;
  let arr = gamesBySlug.get(g.slug);
  if (!arr) {
    arr = [];
    gamesBySlug.set(g.slug, arr);
  }
  arr.push(g);
}

type CrazyCard = {
  badge: string;
  tone: "glory" | "roast" | "neutral";
  headline: string;
  detail: string;
  meta: string;
};

function fmtSquad(sq: string[]): string {
  if (!sq.length) return "Solo";
  return `w/ ${sq.slice(0, 4).join(", ")}`;
}

// Per-person crazy games
const perPerson: Record<string, CrazyCard[]> = {};
for (const p of stats.people) {
  if (!p.hasLol) continue;
  const gs = gamesBySlug.get(p.slug) || [];
  if (!gs.length) continue;

  const cards: CrazyCard[] = [];
  const usedKeys = new Set<string>();
  const addCard = (key: string, card: CrazyCard) => {
    if (usedKeys.has(key) || cards.length >= 6) return;
    usedKeys.add(key);
    cards.push(card);
  };

  // 1. Pentakills!
  const pentas = gs.filter((g) => g.pentas > 0).sort((a, b) => b.pentas - a.pentas || b.kills - a.kills);
  for (const g of pentas.slice(0, 2)) {
    addCard(`penta-${g.matchId}`, {
      badge: g.pentas > 1 ? `${g.pentas}× PENTAKILL` : "PENTAKILL",
      tone: "glory",
      headline: `${g.champion} • ${g.kills}/${g.deaths}/${g.assists}`,
      detail: `${g.win ? "Victory" : "Still Lost 💀"} • ${g.damage.toLocaleString()} dmg in ${g.durationMin} min`,
      meta: `${g.queue} • ${g.date} • ${fmtSquad(g.squadmates)}`,
    });
  }

  // 2. Longest Marathon
  const longest = [...gs].sort((a, b) => b.durationMin - a.durationMin)[0];
  if (longest && longest.durationMin >= 38) {
    addCard(`long-${longest.matchId}`, {
      badge: `MARATHON • ${longest.durationMin} MIN`,
      tone: longest.win ? "neutral" : "roast",
      headline: `${longest.champion} • ${longest.kills}/${longest.deaths}/${longest.assists}`,
      detail: `${longest.win ? "Survived for the W" : "All that suffering for an L"} • ${longest.damage.toLocaleString()} dmg`,
      meta: `${longest.queue} • ${longest.date} • ${fmtSquad(longest.squadmates)}`,
    });
  }

  // 3. Most Kills Pop-off
  const topKills = [...gs].sort((a, b) => b.kills - a.kills)[0];
  if (topKills && topKills.kills >= 18) {
    addCard(`kills-${topKills.matchId}`, {
      badge: `${topKills.kills}-KILL POP-OFF`,
      tone: "glory",
      headline: `${topKills.champion} • ${topKills.kills}/${topKills.deaths}/${topKills.assists}`,
      detail: `${topKills.win ? "Absolute lobby takeover" : "Dropped a nuclear bomb and STILL lost"} • ${topKills.damage.toLocaleString()} dmg`,
      meta: `${topKills.queue} • ${topKills.date} • ${fmtSquad(topKills.squadmates)}`,
    });
  }

  // 4. Tragic Loss (high kills in a loss)
  const tragic = gs.filter((g) => !g.win && g.kills >= 16).sort((a, b) => b.kills - a.kills)[0];
  if (tragic && !usedKeys.has(`kills-${tragic.matchId}`)) {
    addCard(`tragic-${tragic.matchId}`, {
      badge: "TRAGIC LOSS",
      tone: "roast",
      headline: `${tragic.kills}/${tragic.deaths}/${tragic.assists} LOSS on ${tragic.champion}`,
      detail: `Dealt ${tragic.damage.toLocaleString()} dmg across ${tragic.durationMin} min and still watched the Nexus explode`,
      meta: `${tragic.queue} • ${tragic.date} • ${fmtSquad(tragic.squadmates)}`,
    });
  }

  // 5. Single-Game ?-Ping Meltdown
  const topPings = [...gs].sort((a, b) => b.questionPings - a.questionPings)[0];
  if (topPings && topPings.questionPings >= 14) {
    addCard(`pings-${topPings.matchId}`, {
      badge: `${topPings.questionPings} “?” PINGS IN 1 GAME`,
      tone: "roast",
      headline: `${topPings.champion} • ${topPings.kills}/${topPings.deaths}/${topPings.assists}`,
      detail: `Hit the enemy-missing ping every ${Math.max(1, Math.round((topPings.durationMin * 60) / topPings.questionPings))} seconds (${topPings.win ? "Win" : "Loss"})`,
      meta: `${topPings.queue} • ${topPings.date} • ${fmtSquad(topPings.squadmates)}`,
    });
  }

  // 6. Pacifist Carry-Me Win OR Highest Damage Nuke OR Gray-Screen Prison OR Control Ward Maniac
  const pacifist = gs.filter((g) => g.win && g.kills === 0 && g.deaths >= 6 && g.durationMin >= 18).sort((a, b) => b.deaths - a.deaths)[0];
  if (pacifist) {
    addCard(`pacifist-${pacifist.matchId}`, {
      badge: "PACIFIST CARRY-ME WIN",
      tone: "roast",
      headline: `0/${pacifist.deaths}/${pacifist.assists} WIN on ${pacifist.champion}`,
      detail: `Zero kills, ${pacifist.deaths} deaths, shamelessly collected the LP anyway`,
      meta: `${pacifist.queue} • ${pacifist.date} • ${fmtSquad(pacifist.squadmates)}`,
    });
  }

  const topDmg = [...gs].sort((a, b) => b.damage - a.damage)[0];
  if (topDmg && topDmg.damage >= 75000 && !usedKeys.has(`kills-${topDmg.matchId}`)) {
    addCard(`dmg-${topDmg.matchId}`, {
      badge: `${Math.round(topDmg.damage / 1000)}K DAMAGE NUKE`,
      tone: "glory",
      headline: `${topDmg.champion} • ${topDmg.damage.toLocaleString()} dmg`,
      detail: `${topDmg.kills}/${topDmg.deaths}/${topDmg.assists} (${topDmg.win ? "Win" : "Loss"}) in ${topDmg.durationMin} min`,
      meta: `${topDmg.queue} • ${topDmg.date} • ${fmtSquad(topDmg.squadmates)}`,
    });
  }

  const topDead = gs.filter((g) => g.validDeadTime).sort((a, b) => b.deadMin - a.deadMin)[0];
  if (topDead && topDead.deadMin >= 10) {
    addCard(`dead-${topDead.matchId}`, {
      badge: `${topDead.deadMin} MIN DEAD IN 1 GAME`,
      tone: "roast",
      headline: `${topDead.champion} • ${topDead.kills}/${topDead.deaths}/${topDead.assists}`,
      detail: `Spent ${Math.round((topDead.deadMin / topDead.durationMin) * 100)}% of a ${topDead.durationMin}-min game watching the respawn timer`,
      meta: `${topDead.queue} • ${topDead.date} • ${fmtSquad(topDead.squadmates)}`,
    });
  }

  const topWards = [...gs].sort((a, b) => b.controlWards - a.controlWards)[0];
  if (topWards && topWards.controlWards >= 12) {
    addCard(`wards-${topWards.matchId}`, {
      badge: `${topWards.controlWards} CONTROL WARDS`,
      tone: "neutral",
      headline: `${topWards.champion} • ${(topWards.controlWards * 75).toLocaleString()}g on pinks`,
      detail: `${topWards.kills}/${topWards.deaths}/${topWards.assists} (${topWards.win ? "Win" : "Loss"}) — funding the entire Rift ward economy`,
      meta: `${topWards.queue} • ${topWards.date} • ${fmtSquad(topWards.squadmates)}`,
    });
  }

  perPerson[p.slug] = cards;
}

// Server-wide Hall of Madness records
const validDeadGames = allGames.filter((g) => g.validDeadTime);
const srGames = allGames.filter((g) => ["Ranked Solo/Duo", "Ranked Flex", "Normal Draft", "Swiftplay", "Clash"].includes(g.queue));

const serverRecords = [
  {
    label: "Longest Marathon Game",
    tone: "neutral",
    game: [...allGames].sort((a, b) => b.durationMin - a.durationMin)[0]!,
    stat: (g: FormattedGame) => `${g.durationMin} min • ${g.kills}/${g.deaths}/${g.assists} ${g.champion} (${g.win ? "W" : "L"})`,
  },
  {
    label: "Most Kills in One Game",
    tone: "glory",
    game: [...allGames].sort((a, b) => b.kills - a.kills)[0]!,
    stat: (g: FormattedGame) => `${g.kills}/${g.deaths}/${g.assists} on ${g.champion} (${g.queue})`,
  },
  {
    label: "Most Deaths in One Game",
    tone: "roast",
    game: [...allGames].sort((a, b) => b.deaths - a.deaths)[0]!,
    stat: (g: FormattedGame) => `${g.kills}/${g.deaths}/${g.assists} on ${g.champion} — and still ${g.win ? "WON" : "lost"}`,
  },
  {
    label: "Biggest Damage Nuke",
    tone: "glory",
    game: [...allGames].sort((a, b) => b.damage - a.damage)[0]!,
    stat: (g: FormattedGame) => `${g.damage.toLocaleString()} dmg on ${g.champion} (${g.queue})`,
  },
  {
    label: "Single-Game “?” Ping Meltdown",
    tone: "roast",
    game: [...allGames].sort((a, b) => b.questionPings - a.questionPings)[0]!,
    stat: (g: FormattedGame) => `${g.questionPings} “?” pings in one ${g.champion} game (${g.queue})`,
  },
  {
    label: "Most Tragic Loss",
    tone: "roast",
    game: [...allGames].filter((g) => !g.win).sort((a, b) => b.kills - a.kills)[0]!,
    stat: (g: FormattedGame) => `${g.kills}/${g.deaths}/${g.assists} LOSS on ${g.champion} (${g.queue})`,
  },
  {
    label: "Ultimate Pacifist Carry-Me Win",
    tone: "roast",
    game: [...allGames].filter((g) => g.win && g.kills === 0 && g.durationMin >= 18).sort((a, b) => b.deaths - a.deaths)[0]!,
    stat: (g: FormattedGame) => `0/${g.deaths}/${g.assists} WIN on ${g.champion} (${g.queue})`,
  },
  {
    label: "Longest Single-Game Gray Screen",
    tone: "roast",
    game: [...validDeadGames].sort((a, b) => b.deadMin - a.deadMin)[0]!,
    stat: (g: FormattedGame) => `${g.deadMin} min dead out of ${g.durationMin} min (${g.champion})`,
  },
  {
    label: "Most Control Wards in One Game",
    tone: "neutral",
    game: [...srGames].sort((a, b) => b.controlWards - a.controlWards)[0]!,
    stat: (g: FormattedGame) => `${g.controlWards} control wards (${(g.controlWards * 75).toLocaleString()}g) on ${g.champion}`,
  },
  {
    label: "Most Assists in One Game",
    tone: "glory",
    game: [...allGames].sort((a, b) => b.assists - a.assists)[0]!,
    stat: (g: FormattedGame) => `${g.kills}/${g.deaths}/${g.assists} on ${g.champion} (${g.queue})`,
  },
].map((r) => ({
  label: r.label,
  tone: r.tone,
  player: r.game.player,
  slug: r.game.slug,
  stat: r.stat(r.game),
  meta: `${r.game.date} • ${fmtSquad(r.game.squadmates)}`,
}));

// Complete 2026 Pentakill Roll Call
const pentakills = allGames
  .filter((g) => g.pentas > 0)
  .sort((a, b) => b.date.localeCompare(a.date))
  .map((g) => ({
    player: g.player,
    slug: g.slug,
    champion: g.champion,
    pentas: g.pentas,
    kda: `${g.kills}/${g.deaths}/${g.assists}`,
    win: g.win,
    queue: g.queue,
    date: g.date,
    squadmates: g.squadmates,
  }));

const out = { serverRecords, pentakills, perPerson };
fs.writeFileSync(path.join(DATA_DIR, "crazy-games.json"), JSON.stringify(out, null, 2));
console.log(`Wrote crazy-games.json: ${serverRecords.length} server records, ${pentakills.length} penta matches, ${Object.keys(perPerson).length} players with crazy games`);
for (const r of serverRecords) {
  console.log(`  [${r.label}] ${r.player}: ${r.stat} (${r.meta})`);
}
