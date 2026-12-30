import fs from "node:fs";
import path from "node:path";

const BASE = path.resolve(import.meta.dir, "..");
const DATA_DIR = path.join(BASE, "data");
const PEOPLE_PATH = "/Users/jerred/.herdr/worktrees/monorepo/glamer-eoy-review/packages/glitter-context/data/people.json";

type DiscordMsg = {
  id: string;
  channelId: string;
  authorId: string;
  username: string;
  content: string;
  timestamp: string;
  attachmentCount: number;
  referencedMessageId: string | null;
  replyToAuthorId: string | null;
  pinned: boolean;
};

type ScoutMatch = {
  player_id: number;
  player_alias: string;
  discord_id: string | null;
  match_id: string;
  month: string;
  game_start_at: string;
  game_duration_seconds: number;
  queue_id: number;
  queue: string | null;
  game_mode: string | null;
  team_id: number;
  champion_name: string;
  team_position: string | null;
  win: boolean;
  surrendered: boolean;
  early_surrendered: boolean;
  kills: number;
  deaths: number;
  assists: number;
  kda: number;
  creep_score: number;
  gold_earned: number;
  total_damage_dealt_to_champions: number;
  total_damage_taken: number;
  total_heal: number;
  total_heals_on_teammates: number;
  vision_score: number;
  wards_placed: number;
  vision_wards_bought_in_game: number;
  enemy_missing_pings: number;
  all_in_pings: number;
  assist_me_pings: number;
  danger_pings: number;
  on_my_way_pings: number;
  double_kills: number;
  triple_kills: number;
  quadra_kills: number;
  penta_kills: number;
  first_blood_kill: boolean;
  total_time_spent_dead: number;
  longest_time_spent_living: number;
  time_ccing_others: number;
  baron_kills: number;
  dragon_kills: number;
  turret_kills: number;
  placement: number | null;
};

const discordRaw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "discord-2026.json"), "utf8")) as {
  snapshotId: string;
  messages: DiscordMsg[];
};
const channelsMap = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "discord-channels.json"), "utf8")) as Record<
  string,
  { name: string; parentId: string | null; type: number }
>;
const scoutRaw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "scout-2026.json"), "utf8")) as {
  build: string;
  accounts: { player_alias: string; discord_id: string | null }[];
  matches: ScoutMatch[];
};
const peopleJson = JSON.parse(fs.readFileSync(PEOPLE_PATH, "utf8")) as {
  people: { id: string; displayName: string; kind: string; aliases: string[]; discordUserIds: string[] }[];
};

// Known manual bridge for Wanye (Scout has null discord_id; Discord username is wanyekester)
const EXTRA_DISCORD_BY_SCOUT_ALIAS: Record<string, string> = {
  Wanye: "327894775103750154",
};

const MONTHS = [
  "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
  "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const ptHourFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  hour: "numeric",
  hour12: false,
});
const ptDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function parseTimestamp(val: unknown): Date {
  if (val && typeof val === "object" && "micros" in val && typeof (val as { micros: number }).micros === "number") {
    return new Date(Math.floor((val as { micros: number }).micros / 1000));
  }
  return new Date(val as string | number);
}

function toPtHour(iso: unknown): number {
  const h = Number(ptHourFormatter.format(parseTimestamp(iso)));
  return h === 24 ? 0 : h;
}

function toPtDate(iso: unknown): string {
  return ptDateFormatter.format(parseTimestamp(iso));
}

function slugify(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

// 1. Build unified person registry
type PersonEntity = {
  slug: string;
  displayName: string;
  aliases: string[];
  discordIds: string[];
  discordUsername: string | null;
  scoutAlias: string | null;
  peopleJsonId: string | null;
};

const entities: PersonEntity[] = [];
const entityByDiscordId = new Map<string, PersonEntity>();
const entityByScoutAlias = new Map<string, PersonEntity>();

// Seed from Scout players with 2026 games
const scoutAliasesWithGames = new Map<string, { discordId: string | null; games: number }>();
for (const m of scoutRaw.matches) {
  const cur = scoutAliasesWithGames.get(m.player_alias) ?? { discordId: null, games: 0 };
  cur.games++;
  if (m.discord_id) cur.discordId = m.discord_id;
  scoutAliasesWithGames.set(m.player_alias, cur);
}

// Count Discord messages by authorId
const discordMsgsByAuthor = new Map<string, DiscordMsg[]>();
const discordUsernameById = new Map<string, string>();
for (const msg of discordRaw.messages) {
  let list = discordMsgsByAuthor.get(msg.authorId);
  if (!list) {
    list = [];
    discordMsgsByAuthor.set(msg.authorId, list);
  }
  list.push(msg);
  discordUsernameById.set(msg.authorId, msg.username);
}

// First pass: Scout players with >= 20 games OR linked Discord >= 25 msgs
for (const [alias, info] of scoutAliasesWithGames.entries()) {
  const discordId = info.discordId ?? EXTRA_DISCORD_BY_SCOUT_ALIAS[alias] ?? null;
  const dMsgs = discordId ? (discordMsgsByAuthor.get(discordId)?.length ?? 0) : 0;
  if (info.games < 20 && dMsgs < 25) continue;

  const pMatch = peopleJson.people.find(
    (p) =>
      p.kind === "person" &&
      ((discordId && p.discordUserIds.includes(discordId)) ||
        p.displayName.toLowerCase() === alias.toLowerCase() ||
        p.aliases.some((a) => a.toLowerCase() === alias.toLowerCase())),
  );

  const displayName = pMatch ? pMatch.displayName : alias;
  const entity: PersonEntity = {
    slug: slugify(alias === "Ryan" ? "nekoryan" : displayName),
    displayName,
    aliases: [...new Set([...(pMatch?.aliases ?? []), alias].filter((a) => a !== displayName))],
    discordIds: discordId ? [discordId] : [],
    discordUsername: discordId ? (discordUsernameById.get(discordId) ?? null) : null,
    scoutAlias: alias,
    peopleJsonId: pMatch?.id ?? null,
  };
  entities.push(entity);
  entityByScoutAlias.set(alias, entity);
  if (discordId) entityByDiscordId.set(discordId, entity);
}

// Second pass: Discord authors with >= 25 messages not yet in entities
for (const [authorId, msgs] of discordMsgsByAuthor.entries()) {
  if (msgs.length < 25) continue;
  if (entityByDiscordId.has(authorId)) continue;

  const pMatch = peopleJson.people.find((p) => p.kind === "person" && p.discordUserIds.includes(authorId));
  const username = discordUsernameById.get(authorId) ?? authorId;
  const displayName = pMatch ? pMatch.displayName : username.replace(/\.$/, "");
  const entity: PersonEntity = {
    slug: slugify(displayName),
    displayName,
    aliases: pMatch ? [...new Set([...pMatch.aliases, username].filter((a) => a !== displayName))] : [],
    discordIds: [authorId],
    discordUsername: username,
    scoutAlias: null,
    peopleJsonId: pMatch?.id ?? null,
  };
  entities.push(entity);
  entityByDiscordId.set(authorId, entity);
}

// Lookup helper for any Discord authorId -> display name
function resolveDiscordName(authorId: string): string {
  const ent = entityByDiscordId.get(authorId);
  if (ent) return ent.displayName;
  const p = peopleJson.people.find((x) => x.discordUserIds.includes(authorId));
  if (p) return p.displayName;
  return discordUsernameById.get(authorId) ?? `user-${authorId.slice(-4)}`;
}

// 2. Build global TF-IDF word frequencies for distinctive slang
const STOPWORDS = new Set([
  "the","be","to","of","and","a","in","that","have","i","it","for","not","on","with","he","as","you","do","at",
  "this","but","his","by","from","they","we","say","her","she","or","an","will","my","one","all","would","there",
  "their","what","so","up","out","if","about","who","get","which","go","me","when","make","can","like","time","no",
  "just","him","know","take","people","into","year","your","good","some","could","them","see","other","than","then",
  "now","look","only","come","its","over","think","also","back","after","use","two","how","our","work","first","well",
  "way","even","new","want","because","any","these","give","day","most","us","is","are","was","were","been","has","had",
  "did","does","doing","im","ive","dont","cant","wont","thats","its","youre","hes","shes","theyre","weve","id","ill",
  "really","too","very","much","more","here","got","going","still","yeah","yes","nah","ok","okay","oh","uh","um","ah",
  "lol","lmao","haha","hahaha","bro","man","guys","thing","things","something","someone","actually","pretty","maybe",
  "probably","though","tho","gonna","wanna","gotta","kind","sort","little","big","right","left","down","off","still",
  "never","always","already","yet","ever","before","since","while","where","why","been","being","having","making",
  "https","http","com","www","tenor","view","gif","discord","cdn","discordapp","attachments","media","youtube","youtu",
  "twitter","reddit","twitch","imgur","png","jpg","mp4","webp","html","amp","quot",
]);

function tokenize(text: string): string[] {
  const cleaned = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, " ")
    .replace(/<@[!&]?\d+>/g, " ")
    .replace(/<#\d+>/g, " ")
    .toLowerCase();
  const raw = cleaned.match(/[a-z][a-z0-9']{2,20}/g) ?? [];
  return raw.map((w) => w.replace(/^'+|'+$/g, "")).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

const globalWordCounts = new Map<string, number>();
let globalTotalTokens = 0;
for (const m of discordRaw.messages) {
  for (const w of tokenize(m.content)) {
    globalWordCounts.set(w, (globalWordCounts.get(w) ?? 0) + 1);
    globalTotalTokens++;
  }
}

// 3. Pre-group Scout matches by player_alias and by match_id+team_id for squadmate synergy
const matchesByAlias = new Map<string, ScoutMatch[]>();
const matchTeamMembers = new Map<string, { alias: string; win: boolean }[]>();
for (const m of scoutRaw.matches) {
  let list = matchesByAlias.get(m.player_alias);
  if (!list) {
    list = [];
    matchesByAlias.set(m.player_alias, list);
  }
  list.push(m);

  const teamKey = `${m.match_id}::${m.team_id}`;
  let members = matchTeamMembers.get(teamKey);
  if (!members) {
    members = [];
    matchTeamMembers.set(teamKey, members);
  }
  if (!members.some((x) => x.alias === m.player_alias)) {
    members.push({ alias: m.player_alias, win: m.win });
  }
}

// 4. Compute longest streak of YYYY-MM-DD dates
function computeLongestDayStreak(dates: Iterable<string>): number {
  const sorted = [...new Set(dates)].sort();
  if (sorted.length === 0) return 0;
  let best = 1;
  let cur = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = Date.parse(sorted[i - 1]! + "T00:00:00Z");
    const curr = Date.parse(sorted[i]! + "T00:00:00Z");
    if (curr - prev === 86_400_000) {
      cur++;
      if (cur > best) best = cur;
    } else {
      cur = 1;
    }
  }
  return best;
}

// Distinct vibrant Spotify-Wrapped color palettes
const PALETTES = [
  { name: "electric-lime", bg: "#0b0f0a", accent: "#c8ff3d", accent2: "#39ffb6", ink: "#f7fff2" },
  { name: "hot-magenta", bg: "#120712", accent: "#ff3b9a", accent2: "#ffb800", ink: "#fff5fa" },
  { name: "cobalt-volt", bg: "#070c18", accent: "#4d8bff", accent2: "#00f0ff", ink: "#f2f7ff" },
  { name: "solar-tangerine", bg: "#140b06", accent: "#ff6b2c", accent2: "#ffe047", ink: "#fff8f2" },
  { name: "ultraviolet", bg: "#0e081a", accent: "#a855f7", accent2: "#ff5ec4", ink: "#faf5ff" },
  { name: "mint-coral", bg: "#071312", accent: "#2ef2c4", accent2: "#ff6b6b", ink: "#f2fffc" },
  { name: "acid-gold", bg: "#121006", accent: "#ffd426", accent2: "#ff5e3a", ink: "#fffdf0" },
  { name: "crimson-ice", bg: "#15070b", accent: "#ff3b5c", accent2: "#6ee7ff", ink: "#fff4f6" },
];

function cleanQueueName(q: string | null, mode: string | null): string {
  if (!q) return mode || "Other";
  const map: Record<string, string> = {
    solo: "Ranked Solo/Duo",
    flex: "Ranked Flex",
    aram: "ARAM",
    arena: "Arena",
    swiftplay: "Swiftplay",
    draft: "Normal Draft",
    quickplay: "Quickplay",
    clash: "Clash",
    "aram clash": "ARAM Clash",
    custom: "Custom",
    urf: "URF",
    arurf: "ARURF",
    "ultimate spellbook": "Ultimate Spellbook",
    brawl: "Brawl",
  };
  return map[q.toLowerCase()] ?? q;
}

function cleanRoleName(pos: string | null): string | null {
  if (!pos) return null;
  const map: Record<string, string> = {
    TOP: "Top",
    JUNGLE: "Jungle",
    MIDDLE: "Mid",
    BOTTOM: "Bot",
    UTILITY: "Support",
  };
  return map[pos.toUpperCase()] ?? null;
}

function selectSampleMessages(msgs: DiscordMsg[]): { date: string; channel: string; text: string; pinned: boolean }[] {
  // Filter to expressive, non-URL-only human messages
  const candidates = msgs
    .map((m) => {
      const cleaned = m.content.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
      const chName = channelsMap[m.channelId]?.name ?? "general";
      return {
        date: toPtDate(m.timestamp),
        month: m.timestamp.slice(0, 7),
        channel: chName,
        text: cleaned,
        pinned: m.pinned,
        score:
          (m.pinned ? 50 : 0) +
          (cleaned.length >= 25 && cleaned.length <= 220 ? 15 : cleaned.length > 10 ? 5 : 0) +
          (/[!?]/.test(cleaned) ? 4 : 0) +
          (cleaned.split(" ").length >= 5 ? 6 : 0),
      };
    })
    .filter((x) => x.text.length >= 12 && x.text.length <= 280);

  // Take pinned first, then spread across months so LLM sees the full year!
  const chosen: typeof candidates = [];
  const used = new Set<string>();
  for (const c of candidates.filter((x) => x.pinned)) {
    if (chosen.length >= 15) break;
    chosen.push(c);
    used.add(c.date + c.text);
  }

  const byMonth = new Map<string, typeof candidates>();
  for (const c of candidates) {
    if (used.has(c.date + c.text)) continue;
    let arr = byMonth.get(c.month);
    if (!arr) {
      arr = [];
      byMonth.set(c.month, arr);
    }
    arr.push(c);
  }

  // Deterministic stride selection per month, sorted by score
  const perMonthCap = Math.max(6, Math.ceil(95 / Math.max(1, byMonth.size)));
  for (const month of MONTHS) {
    const arr = byMonth.get(month);
    if (!arr || arr.length === 0) continue;
    arr.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date));
    const step = Math.max(1, Math.floor(arr.length / perMonthCap));
    let taken = 0;
    for (let i = 0; i < arr.length && taken < perMonthCap; i += step) {
      chosen.push(arr[i]!);
      taken++;
    }
  }

  return chosen.slice(0, 100).map(({ date, channel, text, pinned }) => ({ date, channel, text, pinned }));
}

// 5. Compute per-person metrics
const peopleStats = entities.map((ent, idx) => {
  const dMsgs = ent.discordIds.flatMap((id) => discordMsgsByAuthor.get(id) ?? []);
  const sMatches = ent.scoutAlias ? (matchesByAlias.get(ent.scoutAlias) ?? []) : [];

  // --- DISCORD ---
  let discordStats: Record<string, unknown> | null = null;
  let sampleMessages: { date: string; channel: string; text: string; pinned: boolean }[] = [];
  if (dMsgs.length > 0) {
    const monthly = Array.from({ length: 12 }, () => 0);
    const hourly = Array.from({ length: 24 }, () => 0);
    const byDay = new Map<string, number>();
    const byChannel = new Map<string, number>();
    const repliedTo = new Map<string, number>();
    const repliedBy = new Map<string, number>();
    const wordCounts = new Map<string, number>();
    let totalWords = 0;
    let totalTokens = 0;
    let attachmentsSent = 0;
    let linksShared = 0;
    let questionsAsked = 0;
    let allCapsCount = 0;
    let laughterCount = 0;
    let pinnedCount = 0;
    let nightOwlCount = 0;

    const myIdSet = new Set(ent.discordIds);
    for (const m of dMsgs) {
      const mIdx = Number(m.timestamp.slice(5, 7)) - 1;
      if (mIdx >= 0 && mIdx < 12) monthly[mIdx]!++;
      const hr = toPtHour(m.timestamp);
      hourly[hr]!++;
      if (hr >= 23 || hr < 4) nightOwlCount++;

      const ptDay = toPtDate(m.timestamp);
      byDay.set(ptDay, (byDay.get(ptDay) ?? 0) + 1);

      const chName = channelsMap[m.channelId]?.name ?? `channel-${m.channelId.slice(-4)}`;
      byChannel.set(chName, (byChannel.get(chName) ?? 0) + 1);

      if (m.replyToAuthorId && !myIdSet.has(m.replyToAuthorId)) {
        repliedTo.set(m.replyToAuthorId, (repliedTo.get(m.replyToAuthorId) ?? 0) + 1);
      }

      attachmentsSent += m.attachmentCount;
      if (/https?:\/\//i.test(m.content)) linksShared++;
      if (m.content.includes("?")) questionsAsked++;
      if (m.pinned) pinnedCount++;
      const letters = m.content.replace(/[^a-zA-Z]/g, "");
      if (letters.length >= 6 && letters === letters.toUpperCase()) allCapsCount++;
      if (/\b(lol|lmao|lmfao|haha+|hehe+|rofl|deadass)\b|[💀😭😂🤣]/i.test(m.content)) laughterCount++;

      const words = m.content.trim().split(/\s+/).filter(Boolean);
      totalWords += words.length;
      for (const tok of tokenize(m.content)) {
        wordCounts.set(tok, (wordCounts.get(tok) ?? 0) + 1);
        totalTokens++;
      }
    }

    // Who replied TO this person?
    for (const m of discordRaw.messages) {
      if (m.replyToAuthorId && myIdSet.has(m.replyToAuthorId) && !myIdSet.has(m.authorId)) {
        repliedBy.set(m.authorId, (repliedBy.get(m.authorId) ?? 0) + 1);
      }
    }

    const peakMonthIdx = monthly.indexOf(Math.max(...monthly));
    const peakDayEntry = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0];
    const peakHour = hourly.indexOf(Math.max(...hourly));
    const nightOwlPct = Math.round((nightOwlCount / dMsgs.length) * 100);

    // Distinctive words (smoothed lift vs server baseline)
    const distinctiveWords = [...wordCounts.entries()]
      .filter(([, c]) => c >= Math.max(3, Math.floor(dMsgs.length / 200)))
      .map(([word, c]) => {
        const userRate = c / Math.max(1, totalTokens);
        const globalRate = (globalWordCounts.get(word) ?? 1) / Math.max(1, globalTotalTokens);
        const lift = userRate / (globalRate + 0.0002);
        return { word, count: c, score: lift * Math.log2(c + 1) };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(({ word, count }) => ({ word, count }));

    const topChannels = [...byChannel.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, count]) => ({ name, count }));

    const topRepliedTo = [...repliedTo.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, count]) => ({ name: resolveDiscordName(id), count }));

    const topRepliedBy = [...repliedBy.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, count]) => ({ name: resolveDiscordName(id), count }));

    sampleMessages = selectSampleMessages(dMsgs);

    discordStats = {
      totalMessages: dMsgs.length,
      shareOfServerPct: Number(((dMsgs.length / discordRaw.messages.length) * 100).toFixed(1)),
      totalWords,
      avgWordsPerMessage: Number((totalWords / dMsgs.length).toFixed(1)),
      activeDays: byDay.size,
      longestStreakDays: computeLongestDayStreak(byDay.keys()),
      peakDay: peakDayEntry ? { date: peakDayEntry[0], count: peakDayEntry[1] } : null,
      monthlyCounts: monthly,
      peakMonth: { label: MONTH_LABELS[peakMonthIdx]!, count: monthly[peakMonthIdx]! },
      hourlyCounts: hourly,
      peakHourPt: peakHour,
      nightOwlPct,
      topChannels,
      topRepliedTo,
      topRepliedBy,
      attachmentsSent,
      linksShared,
      questionsAsked,
      allCapsCount,
      laughterCount,
      pinnedCount,
      distinctiveWords,
    };
  }

  // --- LEAGUE OF LEGENDS ---
  let lolStats: Record<string, unknown> | null = null;
  if (sMatches.length > 0) {
    let wins = 0;
    let totalDurationSec = 0;
    let totalDeadSec = 0;
    let kills = 0;
    let deaths = 0;
    let assists = 0;
    let totalDamage = 0;
    let totalHeal = 0;
    let totalVision = 0;
    let controlWards = 0;
    let doubleKills = 0;
    let tripleKills = 0;
    let quadraKills = 0;
    let pentaKills = 0;
    let firstBloods = 0;
    let baronKills = 0;
    let dragonKills = 0;
    let turretKills = 0;
    let ccSeconds = 0;
    let enemyMissingPings = 0;
    let allInPings = 0;
    let dangerPings = 0;
    let assistMePings = 0;
    let onMyWayPings = 0;
    let surrenderedGames = 0;
    let earlySurrenderGames = 0;
    let lateNightGames = 0;
    let squadGames = 0;

    const monthlyGames = Array.from({ length: 12 }, () => 0);
    const monthlyWins = Array.from({ length: 12 }, () => 0);
    const hourlyGames = Array.from({ length: 24 }, () => 0);
    const byQueue = new Map<string, { games: number; wins: number }>();
    const byRole = new Map<string, { games: number; wins: number }>();
    const byChamp = new Map<string, { games: number; wins: number; kills: number; deaths: number; assists: number }>();
    const byTeammate = new Map<string, { games: number; wins: number }>();

    let curWinStreak = 0;
    let bestWinStreak = 0;
    let curLossStreak = 0;
    let worstLossStreak = 0;

    let mostKillsGame: ScoutMatch = sMatches[0]!;
    let mostDeathsGame: ScoutMatch = sMatches[0]!;
    let highestDamageGame: ScoutMatch = sMatches[0]!;
    let mostQuestionPingsGame: ScoutMatch = sMatches[0]!;
    let longestGame: ScoutMatch = sMatches[0]!;

    for (const m of sMatches) {
      if (m.win) {
        wins++;
        curWinStreak++;
        curLossStreak = 0;
        if (curWinStreak > bestWinStreak) bestWinStreak = curWinStreak;
      } else {
        curLossStreak++;
        curWinStreak = 0;
        if (curLossStreak > worstLossStreak) worstLossStreak = curLossStreak;
      }

      totalDurationSec += m.game_duration_seconds || 0;
      totalDeadSec += m.total_time_spent_dead || 0;
      kills += m.kills || 0;
      deaths += m.deaths || 0;
      assists += m.assists || 0;
      totalDamage += m.total_damage_dealt_to_champions || 0;
      totalHeal += (m.total_heal || 0) + (m.total_heals_on_teammates || 0);
      totalVision += m.vision_score || 0;
      controlWards += m.vision_wards_bought_in_game || 0;
      doubleKills += m.double_kills || 0;
      tripleKills += m.triple_kills || 0;
      quadraKills += m.quadra_kills || 0;
      pentaKills += m.penta_kills || 0;
      if (m.first_blood_kill) firstBloods++;
      baronKills += m.baron_kills || 0;
      dragonKills += m.dragon_kills || 0;
      turretKills += m.turret_kills || 0;
      ccSeconds += m.time_ccing_others || 0;
      enemyMissingPings += m.enemy_missing_pings || 0;
      allInPings += m.all_in_pings || 0;
      dangerPings += m.danger_pings || 0;
      assistMePings += m.assist_me_pings || 0;
      onMyWayPings += m.on_my_way_pings || 0;
      if (m.surrendered) surrenderedGames++;
      if (m.early_surrendered) earlySurrenderGames++;

      const mIdx = Number(m.month.slice(5, 7)) - 1;
      if (mIdx >= 0 && mIdx < 12) {
        monthlyGames[mIdx]!++;
        if (m.win) monthlyWins[mIdx]!++;
      }
      if (m.game_start_at) {
        const hr = toPtHour(m.game_start_at);
        hourlyGames[hr]!++;
        if (hr >= 23 || hr < 4) lateNightGames++;
      }

      const qName = cleanQueueName(m.queue, m.game_mode);
      const qCur = byQueue.get(qName) ?? { games: 0, wins: 0 };
      qCur.games++;
      if (m.win) qCur.wins++;
      byQueue.set(qName, qCur);

      const role = cleanRoleName(m.team_position);
      if (role) {
        const rCur = byRole.get(role) ?? { games: 0, wins: 0 };
        rCur.games++;
        if (m.win) rCur.wins++;
        byRole.set(role, rCur);
      }

      const cCur = byChamp.get(m.champion_name) ?? { games: 0, wins: 0, kills: 0, deaths: 0, assists: 0 };
      cCur.games++;
      if (m.win) cCur.wins++;
      cCur.kills += m.kills || 0;
      cCur.deaths += m.deaths || 0;
      cCur.assists += m.assists || 0;
      byChamp.set(m.champion_name, cCur);

      if ((m.kills || 0) > (mostKillsGame.kills || 0)) mostKillsGame = m;
      if ((m.deaths || 0) > (mostDeathsGame.deaths || 0)) mostDeathsGame = m;
      if ((m.total_damage_dealt_to_champions || 0) > (highestDamageGame.total_damage_dealt_to_champions || 0)) {
        highestDamageGame = m;
      }
      if ((m.enemy_missing_pings || 0) > (mostQuestionPingsGame.enemy_missing_pings || 0)) {
        mostQuestionPingsGame = m;
      }
      if ((m.game_duration_seconds || 0) > (longestGame.game_duration_seconds || 0)) {
        longestGame = m;
      }

      // Squadmates
      const teamMembers = matchTeamMembers.get(`${m.match_id}::${m.team_id}`) ?? [];
      const friendsInGame = teamMembers.filter((tm) => tm.alias !== m.player_alias);
      if (friendsInGame.length > 0) {
        squadGames++;
        for (const f of friendsInGame) {
          const tCur = byTeammate.get(f.alias) ?? { games: 0, wins: 0 };
          tCur.games++;
          if (m.win) tCur.wins++;
          byTeammate.set(f.alias, tCur);
        }
      }
    }

    const totalGames = sMatches.length;
    const champList = [...byChamp.entries()].map(([name, c]) => ({
      name,
      games: c.games,
      wins: c.wins,
      winRate: Math.round((c.wins / c.games) * 100),
      avgKills: Number((c.kills / c.games).toFixed(1)),
      avgDeaths: Number((c.deaths / c.games).toFixed(1)),
      avgAssists: Number((c.assists / c.games).toFixed(1)),
      kda: Number(((c.kills + c.assists) / Math.max(1, c.deaths)).toFixed(2)),
    }));
    const topChampions = [...champList].sort((a, b) => b.games - a.games).slice(0, 5);
    const qualifiedChamps = champList.filter((c) => c.games >= Math.min(10, Math.max(5, Math.floor(totalGames * 0.04))));
    const bestWinrateChamp = [...qualifiedChamps].sort((a, b) => b.winRate - a.winRate || b.games - a.games)[0] ?? null;
    const cursedChamp = [...qualifiedChamps].sort((a, b) => a.winRate - b.winRate || b.games - a.games)[0] ?? null;

    const teammateList = [...byTeammate.entries()].map(([alias, t]) => ({
      name: entityByScoutAlias.get(alias)?.displayName ?? alias,
      slug: entityByScoutAlias.get(alias)?.slug ?? null,
      games: t.games,
      wins: t.wins,
      winRate: Math.round((t.wins / t.games) * 100),
    }));
    const topSquadmates = [...teammateList].sort((a, b) => b.games - a.games).slice(0, 5);
    const qualifiedDuo = teammateList.filter((t) => t.games >= 10);
    const bestSynergy = [...qualifiedDuo].sort((a, b) => b.winRate - a.winRate || b.games - a.games)[0] ?? null;
    const cursedDuo = [...qualifiedDuo].sort((a, b) => a.winRate - b.winRate || b.games - a.games)[0] ?? null;

    const peakMonthIdx = monthlyGames.indexOf(Math.max(...monthlyGames));
    const formatGameSummary = (g: ScoutMatch) => ({
      champion: g.champion_name,
      kills: g.kills,
      deaths: g.deaths,
      assists: g.assists,
      win: g.win,
      queue: cleanQueueName(g.queue, g.game_mode),
      date: g.game_start_at ? toPtDate(g.game_start_at) : g.month,
      durationMin: Math.round((g.game_duration_seconds || 0) / 60),
      damage: g.total_damage_dealt_to_champions || 0,
      questionPings: g.enemy_missing_pings || 0,
    });

    lolStats = {
      totalGames,
      wins,
      losses: totalGames - wins,
      winRate: Number(((wins / totalGames) * 100).toFixed(1)),
      uniqueChampions: byChamp.size,
      totalHoursPlayed: Number((totalDurationSec / 3600).toFixed(1)),
      totalGrayScreenHours: Number((totalDeadSec / 3600).toFixed(1)),
      grayScreenPct: Number(((totalDeadSec / Math.max(1, totalDurationSec)) * 100).toFixed(1)),
      monthlyGames,
      monthlyWins,
      peakMonth: { label: MONTH_LABELS[peakMonthIdx]!, games: monthlyGames[peakMonthIdx]! },
      hourlyGames,
      lateNightGamesPct: Math.round((lateNightGames / totalGames) * 100),
      queues: [...byQueue.entries()]
        .sort((a, b) => b[1].games - a[1].games)
        .slice(0, 5)
        .map(([name, q]) => ({ name, games: q.games, winRate: Math.round((q.wins / q.games) * 100) })),
      roles: [...byRole.entries()]
        .sort((a, b) => b[1].games - a[1].games)
        .map(([name, r]) => ({ name, games: r.games, winRate: Math.round((r.wins / r.games) * 100) })),
      topChampions,
      bestWinrateChamp,
      cursedChamp,
      combat: {
        kills,
        deaths,
        assists,
        overallKda: Number(((kills + assists) / Math.max(1, deaths)).toFixed(2)),
        avgKills: Number((kills / totalGames).toFixed(1)),
        avgDeaths: Number((deaths / totalGames).toFixed(1)),
        avgAssists: Number((assists / totalGames).toFixed(1)),
        totalDamage,
        avgDamage: Math.round(totalDamage / totalGames),
        totalHeal,
        avgVision: Number((totalVision / totalGames).toFixed(1)),
        controlWards,
        doubleKills,
        tripleKills,
        quadraKills,
        pentaKills,
        firstBloods,
        baronKills,
        dragonKills,
        turretKills,
        ccMinutes: Math.round(ccSeconds / 60),
      },
      pings: {
        enemyMissing: enemyMissingPings,
        enemyMissingPerGame: Number((enemyMissingPings / totalGames).toFixed(1)),
        allIn: allInPings,
        danger: dangerPings,
        assistMe: assistMePings,
        onMyWay: onMyWayPings,
      },
      surrenderRate: Number(((surrenderedGames / totalGames) * 100).toFixed(1)),
      earlySurrenderCount: earlySurrenderGames,
      longestWinStreak: bestWinStreak,
      longestLossStreak: worstLossStreak,
      highlights: {
        mostKills: formatGameSummary(mostKillsGame),
        mostDeaths: formatGameSummary(mostDeathsGame),
        highestDamage: formatGameSummary(highestDamageGame),
        mostQuestionPings: formatGameSummary(mostQuestionPingsGame),
        longestGame: formatGameSummary(longestGame),
      },
      squadGamesPct: Math.round((squadGames / totalGames) * 100),
      topSquadmates,
      bestSynergy,
      cursedDuo,
    };
  }

  return {
    slug: ent.slug,
    displayName: ent.displayName,
    aliases: ent.aliases,
    discordUsername: ent.discordUsername,
    hasDiscord: dMsgs.length > 0,
    hasLol: sMatches.length > 0,
    dataTier: dMsgs.length > 0 && sMatches.length > 0 ? "both" : sMatches.length > 0 ? "lol" : "discord",
    palette: PALETTES[idx % PALETTES.length]!,
    discord: discordStats,
    lol: lolStats,
    sampleMessages,
  };
});

// 6. Compute server rankings across people
const byMsgsRank = [...peopleStats]
  .filter((p) => p.discord)
  .sort((a, b) => (b.discord as any).totalMessages - (a.discord as any).totalMessages);
byMsgsRank.forEach((p, i) => {
  (p.discord as any).serverRank = i + 1;
  (p.discord as any).serverTotalChatters = byMsgsRank.length;
});

const byGamesRank = [...peopleStats]
  .filter((p) => p.lol)
  .sort((a, b) => (b.lol as any).totalGames - (a.lol as any).totalGames);
byGamesRank.forEach((p, i) => {
  (p.lol as any).serverGamesRank = i + 1;
  (p.lol as any).serverTotalPlayers = byGamesRank.length;
});

const byQPingsRank = [...peopleStats]
  .filter((p) => p.lol)
  .sort((a, b) => (b.lol as any).pings.enemyMissing - (a.lol as any).pings.enemyMissing);
byQPingsRank.forEach((p, i) => {
  (p.lol as any).pings.serverQuestionPingRank = i + 1;
});

const byGrayRank = [...peopleStats]
  .filter((p) => p.lol)
  .sort((a, b) => (b.lol as any).totalGrayScreenHours - (a.lol as any).totalGrayScreenHours);
byGrayRank.forEach((p, i) => {
  (p.lol as any).serverGrayScreenRank = i + 1;
});

// Sort roster by combined prominence (both-source people first by activity, then single-source)
peopleStats.sort((a, b) => {
  const score = (p: typeof a) =>
    (p.hasDiscord && p.hasLol ? 100_000 : 0) +
    ((p.discord as any)?.totalMessages ?? 0) * 1.5 +
    ((p.lol as any)?.totalGames ?? 0) * 2;
  return score(b) - score(a);
});

// Global summary
const totalLolHours = Number(
  (scoutRaw.matches.reduce((acc, m) => acc + (m.game_duration_seconds || 0), 0) / 3600).toFixed(0),
);
const totalQuestionPings = scoutRaw.matches.reduce((acc, m) => acc + (m.enemy_missing_pings || 0), 0);
const totalPentas = scoutRaw.matches.reduce((acc, m) => acc + (m.penta_kills || 0), 0);
const totalKills = scoutRaw.matches.reduce((acc, m) => acc + (m.kills || 0), 0);
const totalDeaths = scoutRaw.matches.reduce((acc, m) => acc + (m.deaths || 0), 0);
const totalGrayHours = Number(
  (scoutRaw.matches.reduce((acc, m) => acc + (m.total_time_spent_dead || 0), 0) / 3600).toFixed(0),
);
const uniqueMatchIds = new Set(scoutRaw.matches.map((m) => m.match_id)).size;

const output = {
  generatedAt: new Date().toISOString(),
  year: 2026,
  global: {
    totalPeople: peopleStats.length,
    bothCount: peopleStats.filter((p) => p.dataTier === "both").length,
    lolOnlyCount: peopleStats.filter((p) => p.dataTier === "lol").length,
    discordOnlyCount: peopleStats.filter((p) => p.dataTier === "discord").length,
    discord: {
      totalMessages: discordRaw.messages.length,
      snapshotId: discordRaw.snapshotId,
      topChatter: byMsgsRank[0] ? { name: byMsgsRank[0].displayName, count: (byMsgsRank[0].discord as any).totalMessages } : null,
    },
    lol: {
      uniqueMatches: uniqueMatchIds,
      playerMatchRows: scoutRaw.matches.length,
      totalHours: totalLolHours,
      totalGrayScreenHours: totalGrayHours,
      totalKills,
      totalDeaths,
      totalQuestionPings,
      totalPentas,
      topGrinder: byGamesRank[0] ? { name: byGamesRank[0].displayName, games: (byGamesRank[0].lol as any).totalGames } : null,
      topQuestionPinger: byQPingsRank[0] ? { name: byQPingsRank[0].displayName, pings: (byQPingsRank[0].lol as any).pings.enemyMissing } : null,
    },
  },
  people: peopleStats,
};

fs.writeFileSync(path.join(DATA_DIR, "computed-stats.json"), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output.global, null, 2));
console.log("\nROSTER (" + peopleStats.length + "):");
for (const p of peopleStats) {
  const d = p.discord as any;
  const l = p.lol as any;
  console.log(
    `${p.slug.padEnd(18)} | ${p.displayName.padEnd(15)} | ${p.dataTier.padEnd(7)} | msgs: ${String(d?.totalMessages ?? 0).padStart(4)} | games: ${String(l?.totalGames ?? 0).padStart(4)} | ?pings: ${String(l?.pings?.enemyMissing ?? 0).padStart(5)} | topChamp: ${l?.topChampions?.[0]?.name ?? "-"}`,
  );
}
