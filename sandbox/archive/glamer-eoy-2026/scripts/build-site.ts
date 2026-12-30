import fs from "node:fs";
import path from "node:path";

const BASE = path.resolve(import.meta.dir, "..");
const DATA_DIR = path.join(BASE, "data");
const INSIGHTS_DIR = path.join(DATA_DIR, "insights-v2");
const SITE_DIR = path.join(BASE, "site");
const CHAMPS_DIR = path.join(SITE_DIR, "assets", "champs");
const PORTRAITS_DIR = path.join(SITE_DIR, "assets", "portraits");
const SLIDES_ART_DIR = path.join(SITE_DIR, "assets", "slides");
const POKEMON_ART_DIR = path.join(SITE_DIR, "assets", "pokemon");

fs.mkdirSync(SITE_DIR, { recursive: true });

const stats = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "computed-stats.json"), "utf8"));
const crazyGames = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "crazy-games.json"), "utf8"));
const yearbook = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "yearbook.json"), "utf8"));
const pokemonMap = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pokemon.json"), "utf8"));
const duoMatrix = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "duo-matrix.json"), "utf8"));
const queueStats = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "queue-stats.json"), "utf8"));
const insights: Record<string, any> = {};
const profiles: Record<string, any> = {};
for (let i = 0; i < 6; i++) {
  Object.assign(insights, JSON.parse(fs.readFileSync(path.join(INSIGHTS_DIR, `batch-${i}.json`), "utf8")));
  Object.assign(profiles, JSON.parse(fs.readFileSync(path.join(DATA_DIR, "profiles", `batch-${i}.json`), "utf8")));
}
const yearbookBySlug = new Map<string, any[]>();
for (const aw of yearbook.awards || []) {
  const list = yearbookBySlug.get(aw.winnerSlug) ?? [];
  list.push(aw);
  yearbookBySlug.set(aw.winnerSlug, list);
}

const availableChamps = new Set(fs.existsSync(CHAMPS_DIR) ? fs.readdirSync(CHAMPS_DIR) : []);
const availablePortraits = new Set(fs.existsSync(PORTRAITS_DIR) ? fs.readdirSync(PORTRAITS_DIR) : []);
const availableSlideArt = new Set(fs.existsSync(SLIDES_ART_DIR) ? fs.readdirSync(SLIDES_ART_DIR) : []);

function slideArtSrc(slug: string, slot: "chat" | "stand" | "rift", fallback: string): string {
  const fname = `${slug}-${slot}.jpg`;
  return availableSlideArt.has(fname) ? `./assets/slides/${fname}` : fallback;
}

function portraitImgTag(slug: string, name: string, size = 48, cls = "portrait-ico"): string {
  if (!availablePortraits.has(`${slug}.jpg`)) return "";
  return `<img class="${cls}" src="./assets/portraits/${esc(slug)}.jpg?v=17" alt="${esc(name)} portrait" width="${size}" height="${size}" loading="lazy" />`;
}

function prettyQueue(q: string | undefined): string {
  if (!q) return "";
  const map: Record<string, string> = {
    "aram mayhem": "ARAM Mayhem",
    "draft pick": "Normal Draft",
    "ranked 5s": "Ranked Flex",
    "solo": "Ranked Solo/Duo",
    "flex": "Ranked Flex",
    "aram": "ARAM",
    "arena": "Arena",
    "swiftplay": "Swiftplay",
    "quickplay": "Quickplay",
    "clash": "Clash",
    "aram clash": "ARAM Clash",
    "custom": "Custom",
  };
  return map[q.toLowerCase()] ?? q;
}
const MONTH_LABELS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtNum(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "0";
  return Math.round(n).toLocaleString("en-US");
}

function fmtHourPt(hr: number): string {
  const h = ((hr % 24) + 24) % 24;
  if (h === 0) return "12 AM";
  if (h < 12) return `${h} AM`;
  if (h === 12) return "12 PM";
  return `${h - 12} PM`;
}

function champImgTag(name: string | undefined, size = 36, cls = "champ-ico"): string {
  if (!name || !availableChamps.has(`${name}.png`)) return "";
  return `<img class="${cls}" src="./assets/champs/${esc(name)}.png" alt="${esc(name)}" width="${size}" height="${size}" loading="lazy" />`;
}

function computeStandAndOvr(p: any) {
  const d = p.discord;
  const l = p.lol;
  const clamp = (v: number) => Math.max(12, Math.min(100, Math.round(v)));
  const chat = d ? clamp((Math.log10(d.totalMessages + 1) / Math.log10(1800)) * 100) : 10;
  const grind = l ? clamp((Math.log10(l.totalGames + 1) / Math.log10(2000)) * 100) : 10;
  const ping = l ? clamp((Math.log10(l.pings.enemyMissing + 1) / Math.log10(19100)) * 100) : 12;
  const death = l ? clamp((l.totalGrayScreenHours / 150) * 100) : 15;
  const carry = l
    ? clamp((l.winRate - 30) * 1.8 + Math.min(35, l.combat.overallKda * 9) + Math.min(15, l.combat.pentaKills * 6))
    : clamp(40 + (d?.pinnedCount ?? 0) * 6);
  const tilt = l
    ? clamp(l.surrenderRate * 1.6 + l.longestLossStreak * 2.4 + (d?.allCapsCount ?? 0) * 0.4)
    : clamp(30 + (d?.allCapsCount ?? 0) * 1.2 + (d?.nightOwlPct ?? 0) * 0.8);

  const grade = (v: number) => (v >= 90 ? "S" : v >= 75 ? "A" : v >= 55 ? "B" : v >= 35 ? "C" : v >= 20 ? "D" : "E");
  const ovr = Math.max(
    58,
    Math.min(
      99,
      Math.round(
        (d && l
          ? chat * 0.22 + grind * 0.26 + carry * 0.24 + ping * 0.14 + death * 0.14
          : l
            ? grind * 0.38 + carry * 0.32 + ping * 0.15 + death * 0.15
            : chat * 0.5 + tilt * 0.25 + carry * 0.25) *
          0.98 +
          12,
      ),
    ),
  );

  return {
    ovr,
    axes: [
      { label: "CHAT", val: chat, rank: grade(chat) },
      { label: "GRIND", val: grind, rank: grade(grind) },
      { label: "CARRY", val: carry, rank: grade(carry) },
      { label: "PING", val: ping, rank: grade(ping) },
      { label: "DEAD", val: death, rank: grade(death) },
      { label: "TILT", val: tilt, rank: grade(tilt) },
    ],
  };
}

function renderStandRadarSvg(axes: { label: string; val: number; rank: string }[]): string {
  const cx = 130;
  const cy = 122;
  const rMax = 72;
  const pt = (i: number, frac: number) => {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 6;
    return [cx + Math.cos(a) * rMax * frac, cy + Math.sin(a) * rMax * frac];
  };
  const ring = (frac: number) =>
    axes.map((_, i) => pt(i, frac).map((n) => n.toFixed(1)).join(",")).join(" ");
  const dataPoly = axes.map((ax, i) => pt(i, Math.max(0.15, ax.val / 100)).map((n) => n.toFixed(1)).join(",")).join(" ");
  const spokes = axes
    .map((_, i) => {
      const [x, y] = pt(i, 1);
      return `<line x1="${cx}" y1="${cy}" x2="${x!.toFixed(1)}" y2="${y!.toFixed(1)}" stroke="rgba(244,239,230,0.22)" stroke-width="1"/>`;
    })
    .join("");
  const labels = axes
    .map((ax, i) => {
      const [x, y] = pt(i, 1.32);
      return `<text x="${x!.toFixed(1)}" y="${(y! - 3).toFixed(1)}" text-anchor="middle" fill="rgba(244,239,230,0.78)" font-family="IBM Plex Mono,monospace" font-size="9.5" font-weight="600">${ax.label}</text>
              <text x="${x!.toFixed(1)}" y="${(y! + 10).toFixed(1)}" text-anchor="middle" fill="#e8c547" font-family="Anton,sans-serif" font-size="13">${ax.rank}</text>`;
    })
    .join("");

  return `<svg viewBox="0 0 260 248" style="width:100%;max-width:248px;height:auto;display:block;margin:0 auto" role="img" aria-label="Stand stat radar chart">
    <polygon points="${ring(1)}" fill="none" stroke="rgba(244,239,230,0.35)" stroke-width="1.5"/>
    <polygon points="${ring(0.66)}" fill="none" stroke="rgba(244,239,230,0.16)" stroke-width="1"/>
    <polygon points="${ring(0.33)}" fill="none" stroke="rgba(244,239,230,0.12)" stroke-width="1"/>
    ${spokes}
    <polygon points="${dataPoly}" fill="rgba(244,63,94,0.32)" stroke="#e8c547" stroke-width="2"/>
    ${labels}
  </svg>`;
}

function renderBarsSvg(counts: number[], barFill: string, peakFill: string, labelFill: string): string {
  const max = Math.max(1, ...counts);
  const bars = counts
    .map((val, i) => {
      const barH = Math.max(3, Math.round((val / max) * 66));
      const x = 10 + i * 29;
      const y = 74 - barH;
      const fill = val === max && val > 0 ? peakFill : barFill;
      return `<rect x="${x}" y="${y}" width="20" height="${barH}" rx="1.5" fill="${fill}"/>
              <text x="${x + 10}" y="91" text-anchor="middle" fill="${labelFill}" font-size="9.5" font-family="IBM Plex Mono,monospace">${MONTH_LABELS[i]}</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 364 98" class="chart-svg" role="img" aria-label="Monthly bar chart">${bars}</svg>`;
}

function renderClockSvg(counts: number[], stroke: string, fill: string, labelFill: string): string {
  const max = Math.max(1, ...counts);
  const padX = 10;
  const step = 344 / 23;
  const pts = counts.map((v, i) => `${(padX + i * step).toFixed(1)},${(72 - Math.round((v / max) * 60)).toFixed(1)}`);
  const poly = `${padX},74 ${pts.join(" ")} ${(padX + 23 * step).toFixed(1)},74`;
  return `<svg viewBox="0 0 364 98" class="chart-svg" role="img" aria-label="24-hour Pacific Time activity">
    <polygon points="${poly}" fill="${fill}"/>
    <polyline points="${pts.join(" ")}" fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linejoin="round"/>
    <text x="10" y="91" fill="${labelFill}" font-size="9" font-family="IBM Plex Mono,monospace">12a</text>
    <text x="100" y="91" text-anchor="middle" fill="${labelFill}" font-size="9" font-family="IBM Plex Mono,monospace">6a</text>
    <text x="182" y="91" text-anchor="middle" fill="${labelFill}" font-size="9" font-family="IBM Plex Mono,monospace">12p</text>
    <text x="268" y="91" text-anchor="middle" fill="${labelFill}" font-size="9" font-family="IBM Plex Mono,monospace">6p</text>
    <text x="354" y="91" text-anchor="end" fill="${labelFill}" font-size="9" font-family="IBM Plex Mono,monospace">11p PT</text>
  </svg>`;
}

// 3/5 Balanced Editorial Zine CSS — calm hairlines, generous whitespace, real artwork, restrained pops
const SHARED_CSS = `
:root {
  --ink: #151412;
  --muted: #5e5a53;
  --bone: #f5f1e8;
  --bone-2: #ece6d9;
  --mist: #e9eeea;
  --pine: #102a1d;
  --obsidian: #111214;
  --tangerine: #f07427;
  --blonde: #16a34a;
  --jojo: #1a163d;
  --jojo-gold: #e8c547;
  --jojo-rose: #f43f5e;
  --navy: #101726;
  --hextech: #c8aa6e;
  --crimson: #c82829;
  --rule: rgba(21, 20, 18, 0.16);
  --rule-strong: rgba(21, 20, 18, 0.85);
  --font-display: "Anton", "Impact", sans-serif;
  --font-sans: "Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace;
}

* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bone);
  color: var(--ink);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
  min-height: 100%;
}
a { color: inherit; text-decoration: none; }
img { display: block; max-width: 100%; }

/* Interactive background canvas + bespoke per-person risograph texture layer */
#bgTex {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  background-size: cover;
  background-position: center;
  pointer-events: none;
  z-index: 0;
  opacity: 0.22;
  transition: opacity 0.25s ease;
}
body.s-navy-bg #bgTex,
body.s-jojo-bg #bgTex,
body.s-obsidian-bg #bgTex,
body.s-pine-bg #bgTex { opacity: 0.26; }
body.s-tangerine-bg #bgTex { opacity: 0.1; mix-blend-mode: multiply; }
body.full-view #bgTex { opacity: 0; }
#bgCanvas {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 0;
}
.index-wrap, .slides-stage, .slide-inner {
  position: relative;
  z-index: 1;
}
/* Subtle tactile print crop marks on zine surfaces */
.hero-art, .art-frame {
  transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);
}
.hero-art:hover, .art-frame:hover {
  transform: translateY(-2px);
}
/* Slide surfaces stay transparent-friendly so the fixed canvas paints the theme + FX cleanly */
.deck-shell { background: transparent; }
.slides-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
body.full-view .slides-stage {
  flex: none;
  overflow: visible;
}
.slide { background: transparent !important; }
body.s-bone-bg { background: var(--bone); }
body.s-mist-bg { background: var(--mist); }
body.s-jojo-bg { background: var(--jojo); }
body.s-obsidian-bg { background: var(--obsidian); }
body.s-navy-bg { background: var(--navy); }
body.s-tangerine-bg { background: var(--tangerine); }
body.s-pine-bg { background: var(--pine); }
body.full-view .slide.s-bone { background: var(--bone) !important; }
body.full-view .slide.s-mist { background: var(--mist) !important; }
body.full-view .slide.s-jojo { background: var(--jojo) !important; }
body.full-view .slide.s-obsidian { background: var(--obsidian) !important; }
body.full-view .slide.s-navy { background: var(--navy) !important; }
body.full-view .slide.s-tangerine { background: var(--tangerine) !important; }
body.full-view .slide.s-pine { background: var(--pine) !important; }

.champ-ico {
  border-radius: 4px;
  border: 1px solid rgba(21, 20, 18, 0.25);
  object-fit: cover;
  flex-shrink: 0;
}
.portrait-ico {
  border-radius: 3px;
  border: 1px solid rgba(21, 20, 18, 0.35);
  object-fit: cover;
  flex-shrink: 0;
  background: var(--bone-2);
}

/* ==================== INDEX PAGE (3/5 ZINE COVER + CLEAN DIRECTORY) ==================== */
.index-wrap {
  max-width: 1240px;
  margin: 0 auto;
  padding: 28px 32px 84px;
}

.zine-topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
  padding-bottom: 14px;
  border-bottom: 1.5px solid var(--rule-strong);
}
.blonde-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  background: var(--blonde);
  margin-right: 7px;
  vertical-align: middle;
}

.hero-split {
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  gap: 36px;
  align-items: center;
  padding: 36px 0 32px;
  border-bottom: 1.5px solid var(--rule-strong);
}
.hero-tag {
  display: inline-block;
  background: var(--crimson);
  color: var(--bone);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  padding: 4px 10px;
  margin-bottom: 14px;
}
.hero-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(3.4rem, 6.8vw, 5.8rem);
  line-height: 0.9;
  letter-spacing: 0.01em;
  text-transform: uppercase;
}
.hero-sub {
  margin: 16px 0 0;
  font-size: 1.06rem;
  line-height: 1.55;
  color: var(--muted);
  max-width: 500px;
}
.hero-art {
  border: 1.5px solid var(--rule-strong);
  background: var(--bone-2);
  padding: 8px;
}
.hero-art img {
  width: 100%;
  height: auto;
  aspect-ratio: 16 / 9;
  object-fit: cover;
}
.hero-art-cap {
  margin-top: 7px;
  display: flex;
  justify-content: space-between;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--muted);
  text-transform: uppercase;
}

/* Clean Broadcast Ledger Strip */
.ledger-strip {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  border-bottom: 1.5px solid var(--rule-strong);
}
.ledger-cell {
  padding: 18px 14px;
  border-right: 1px solid var(--rule);
}
.ledger-cell:last-child { border-right: none; }
.lc-num {
  font-family: var(--font-display);
  font-size: 1.9rem;
  line-height: 1;
}
.lc-lbl {
  margin-top: 4px;
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

/* Filter Bar */
.toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 24px 0 20px;
}
.filter-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.pill-btn {
  appearance: none;
  background: transparent;
  color: var(--muted);
  border: 1px solid var(--rule);
  padding: 6px 13px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  cursor: pointer;
  transition: all 0.14s ease;
}
.pill-btn:hover { color: var(--ink); border-color: var(--ink); }
.pill-btn.active { background: var(--ink); color: var(--bone); border-color: var(--ink); }

.search-input {
  background: #fff;
  color: var(--ink);
  border: 1px solid var(--rule);
  padding: 7px 13px;
  font-family: var(--font-mono);
  font-size: 12px;
  min-width: 240px;
  outline: none;
}
.search-input:focus { border-color: var(--ink); }

/* Calm Zine Roster Grid (accent stripe + real champ portrait + clean OVR) */
.roster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
}
.glamer-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
  padding: 18px 20px;
  background: #fbf9f4;
  border: 1px solid var(--rule);
  border-top: 3px solid var(--card-accent, var(--ink));
  transition: transform 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}
.glamer-card:hover {
  transform: translateY(-2px);
  border-color: var(--ink);
  border-top-color: var(--card-accent, var(--ink));
  background: #ffffff;
}
.glamer-card[hidden] { display: none; }

.gc-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}
.gc-id {
  display: flex;
  align-items: center;
  gap: 11px;
}
.gc-name {
  font-family: var(--font-display);
  font-size: 1.65rem;
  line-height: 0.96;
  text-transform: uppercase;
}
.gc-handle {
  margin-top: 3px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--muted);
}
.gc-ovr {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  padding: 3px 7px;
  border: 1px solid var(--rule);
  color: var(--ink);
  white-space: nowrap;
}
.gc-arch {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--card-accent, var(--crimson));
}
.gc-tag {
  margin: 5px 0 0;
  font-size: 0.9rem;
  line-height: 1.44;
  color: var(--muted);
}
.gc-foot {
  padding-top: 10px;
  border-top: 1px solid var(--rule);
  display: flex;
  justify-content: space-between;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--muted);
}
.gc-cta { color: var(--ink); font-weight: 700; }

/* Index Sections (Hall of Madness & Pentakill Roll Call) */
.idx-section {
  margin-top: 56px;
  padding-top: 24px;
  border-top: 1.5px solid var(--rule-strong);
}
.idx-sec-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 18px;
}
.idx-sec-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 2.1rem;
  text-transform: uppercase;
  line-height: 1;
}
.idx-sec-sub {
  font-family: var(--font-mono);
  font-size: 11px;
  text-transform: uppercase;
  color: var(--muted);
}
.madness-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 14px;
}
.mad-card {
  display: block;
  padding: 15px 16px;
  background: #fbf9f4;
  border: 1px solid var(--rule);
  transition: border-color 0.14s;
}
.mad-card[hidden] { display: none; }
.mad-card:hover { border-color: var(--ink); background: #fff; }
.mad-lbl {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  color: var(--crimson);
}
.mad-card.glory .mad-lbl { color: var(--pine); }
.mad-who {
  margin-top: 4px;
  font-family: var(--font-display);
  font-size: 1.35rem;
  text-transform: uppercase;
}
.mad-stat { margin-top: 3px; font-size: 0.88rem; font-weight: 600; }
.mad-meta { margin-top: 5px; font-family: var(--font-mono); font-size: 10px; color: var(--muted); }

.penta-strip { display: flex; flex-wrap: wrap; gap: 7px; }
.penta-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  background: #fbf9f4;
  border: 1px solid var(--rule);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink);
}
.penta-tag:hover { background: var(--ink); color: var(--bone); border-color: var(--ink); }

/* ==================== 3/5 BALANCED STORY DECK ==================== */
html:has(body.deck-page:not(.full-view)),
body.deck-page:not(.full-view) {
  height: 100%;
  height: 100dvh;
  overflow: hidden;
  overscroll-behavior: none;
}
.deck-shell {
  position: fixed;
  inset: 0;
  height: 100%;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  overscroll-behavior: none;
  background: transparent;
}

.deck-topbar {
  flex-shrink: 0;
  position: relative;
  z-index: 40;
  background: rgba(17, 18, 20, 0.96);
  color: var(--bone);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
  padding: calc(10px + env(safe-area-inset-top, 0px)) 28px 10px;
}
.progress-track {
  max-width: 1080px;
  margin: 0 auto 4px;
  display: flex;
  gap: 5px;
  align-items: center;
}
.progress-seg {
  flex: 1;
  height: 20px;
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
  position: relative;
  display: flex;
  align-items: center;
  transition: flex 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.progress-seg::before {
  content: "";
  width: 100%;
  height: 4px;
  border-radius: 2px;
  background: rgba(245, 241, 232, 0.22);
  transition: height 160ms cubic-bezier(0.22, 1, 0.36, 1), background-color 160ms ease;
}
.progress-seg.done::before { background: rgba(245, 241, 232, 0.62); }
.progress-seg.active::before { height: 6px; background: var(--tangerine); }
.progress-seg:hover,
.progress-seg:focus-visible {
  flex: 2.2;
  outline: none;
}
.progress-seg:hover::before,
.progress-seg:focus-visible::before {
  height: 11px;
  background: var(--bone);
}
.progress-seg.active:hover::before,
.progress-seg.active:focus-visible::before {
  background: var(--tangerine);
}
.progress-seg::after {
  content: attr(data-label);
  position: absolute;
  top: calc(100% + 4px);
  left: 50%;
  transform: translateX(-50%) translateY(-4px);
  background: var(--ink);
  color: var(--bone);
  border: 1px solid rgba(245, 241, 232, 0.28);
  padding: 4px 8px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  z-index: 60;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
  transition: opacity 140ms ease, transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
.progress-seg:first-child::after { left: 0; transform: translateY(-4px); }
.progress-seg:last-child::after { left: auto; right: 0; transform: translateY(-4px); }
.progress-seg:hover::after,
.progress-seg:focus-visible::after {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}
.progress-seg:first-child:hover::after,
.progress-seg:first-child:focus-visible::after,
.progress-seg:last-child:hover::after,
.progress-seg:last-child:focus-visible::after {
  transform: translateY(0);
}

.topbar-row {
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.top-btn {
  appearance: none;
  background: transparent;
  color: var(--bone);
  border: 1px solid rgba(245, 241, 232, 0.35);
  padding: 5px 12px;
  font-family: var(--font-mono);
  font-size: 11px;
  text-transform: uppercase;
  cursor: pointer;
}
.top-btn:hover { background: var(--bone); color: var(--ink); }

.slides-stage { flex: 1; display: flex; flex-direction: column; }

.slides-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
body.full-view .slides-stage {
  flex: none;
  overflow: visible;
}
.slide {
  display: none;
  flex: 1 1 auto;
  min-height: 0;
  padding: 36px 40px 38px;
  flex-direction: column;
  justify-content: flex-start;
  position: relative;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-y: contain;
  touch-action: pan-y;
}
.slide.active { display: flex; }
@media (prefers-reduced-motion: no-preference) {
  .slide.active .slide-inner > * {
    animation: revealUp 0.34s cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .slide.active .slide-inner > *:nth-child(2) { animation-delay: 0.04s; }
  .slide.active .slide-inner > *:nth-child(3) { animation-delay: 0.08s; }
  .slide.active .slide-inner > *:nth-child(4) { animation-delay: 0.12s; }
  .slide.active .slide-inner > *:nth-child(5) { animation-delay: 0.16s; }
}
@keyframes revealUp {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
.slide-inner {
  width: 100%;
  max-width: 1080px;
  margin: auto;
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 24px;
}

body.full-view .deck-shell {
  position: static;
  height: auto;
  overflow: visible;
}
body.full-view .deck-topbar {
  position: sticky;
  top: 0;
}
body.full-view .progress-track,
body.full-view .deck-nav { display: none; }
body.full-view .slides-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
body.full-view .slides-stage {
  flex: none;
  overflow: visible;
}
.slide {
  display: flex;
  flex: none;
  min-height: auto;
  overflow: visible;
  border-bottom: 1px solid var(--rule);
  padding: 48px 40px;
}

/* Calm, intentional slide surfaces (quiet bone/mist/obsidian/pine + strategic bold pops) */
.s-bone { background: var(--bone); color: var(--ink); }
.s-mist { background: var(--mist); color: var(--pine); }
.s-jojo { background: var(--jojo); color: var(--bone); }
.s-obsidian { background: var(--obsidian); color: var(--bone); }
.s-navy { background: var(--navy); color: var(--bone); }
.s-tangerine { background: var(--tangerine); color: var(--ink); }
.s-pine { background: var(--pine); color: var(--bone); }

.p-bar, .p-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.78;
}
.p-bar { padding-bottom: 12px; border-bottom: 1px solid currentColor; }
.p-foot { padding-top: 12px; border-top: 1px solid currentColor; }

.p-giant {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(3.6rem, 8.5vw, 6.8rem);
  line-height: 0.9;
  text-transform: uppercase;
}
.p-h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(2rem, 4.2vw, 3.2rem);
  line-height: 0.96;
  text-transform: uppercase;
}
.p-lead {
  margin: 0;
  font-size: 1.08rem;
  line-height: 1.54;
  max-width: 720px;
}

/* Split editorial layout with artwork */
.art-split {
  display: grid;
  grid-template-columns: 1.15fr 0.85fr;
  gap: 32px;
  align-items: center;
}
.art-frame {
  border: 1px solid currentColor;
  padding: 6px;
}
.art-frame img {
  width: 100%;
  height: auto;
  object-fit: cover;
}
.art-banner {
  width: 100%;
  height: 148px;
  object-fit: cover;
  border: 1px solid currentColor;
}

/* Clean hairline stat strip (no heavy boxes) */
.stat-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  border-top: 1px solid currentColor;
  border-bottom: 1px solid currentColor;
}
.stat-item {
  padding: 14px 16px 14px 0;
}
.si-val {
  font-family: var(--font-display);
  font-size: 2.15rem;
  line-height: 0.96;
}
.si-lbl {
  margin-top: 4px;
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  opacity: 0.72;
}

.two-col {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
  gap: 20px;
}
.chart-box {
  border: 1px solid currentColor;
  padding: 14px 16px;
}
.chart-hdr {
  display: flex;
  justify-content: space-between;
  font-family: var(--font-mono);
  font-size: 10.5px;
  text-transform: uppercase;
  opacity: 0.78;
  margin-bottom: 8px;
}
.chart-svg { width: 100%; height: auto; display: block; }

/* JoJo Stand Slide */
.jojo-split {
  display: grid;
  grid-template-columns: 260px 1fr 220px;
  gap: 26px;
  align-items: center;
}
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.chip {
  padding: 4px 9px;
  border: 1px solid rgba(245, 241, 232, 0.35);
  font-family: var(--font-mono);
  font-size: 11px;
}
.chip.gold { border-color: var(--jojo-gold); color: var(--jojo-gold); }

/* Exposé Exhibits (clean editorial left rule) */
.exhibit-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 22px;
}
.exhibit-item {
  border-left: 3px solid var(--crimson);
  padding: 4px 0 4px 18px;
}
.ex-kicker {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 700;
  color: var(--crimson);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.exhibit-item h3 {
  margin: 5px 0 7px;
  font-family: var(--font-display);
  font-size: 1.48rem;
  line-height: 1.05;
  text-transform: uppercase;
}
.exhibit-item p {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.5;
  color: var(--muted);
}

/* Verbatim Quotes (Blonde Obsidian) */
.quotes-wall {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.q-block {
  border-left: 3px solid var(--blonde);
  padding: 2px 0 2px 18px;
}
.q-block:nth-child(even) { border-left-color: var(--tangerine); }
.q-txt {
  margin: 0;
  font-size: clamp(1.15rem, 2vw, 1.48rem);
  font-weight: 700;
  line-height: 1.28;
  color: var(--bone);
}
.q-meta {
  margin-top: 5px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: rgba(245, 241, 232, 0.65);
}
.q-meta strong { color: var(--blonde); font-weight: 600; }
.q-block:nth-child(even) .q-meta strong { color: var(--tangerine); }

/* Clean Ledger Rows (Champions & Squadmates) */
.ledger {
  display: flex;
  flex-direction: column;
}
.ledger-row {
  display: grid;
  grid-template-columns: 1.5fr auto auto;
  gap: 14px;
  align-items: center;
  padding: 10px 0;
  border-bottom: 1px solid currentColor;
}
.ledger-row:first-child { border-top: 1px solid currentColor; }
.lr-champ { display: flex; align-items: center; gap: 11px; font-weight: 700; }
.lr-meta { font-family: var(--font-mono); font-size: 11.5px; opacity: 0.78; }
.lr-wr { font-family: var(--font-mono); font-size: 12px; font-weight: 700; }

/* Crazy Games Clean Grid */
.crazy-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
  gap: 14px;
}
.crazy-tile {
  padding: 15px 17px;
  background: #fbf9f4;
  border: 1px solid var(--rule);
  border-top: 2.5px solid var(--ink);
}
.crazy-tile.roast { border-top-color: var(--crimson); }
.crazy-tile.glory { border-top-color: var(--blonde); }
.ct-badge {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  color: var(--crimson);
}
.crazy-tile.glory .ct-badge { color: var(--pine); }
.ct-head {
  margin-top: 4px;
  font-family: var(--font-display);
  font-size: 1.32rem;
  line-height: 1.05;
}
.ct-det { margin-top: 4px; font-size: 0.88rem; line-height: 1.42; color: var(--muted); }
.ct-meta { margin-top: 6px; font-family: var(--font-mono); font-size: 10px; opacity: 0.7; }

/* Finale Madden Card */
.mut-layout {
  display: grid;
  grid-template-columns: 350px 1fr;
  gap: 32px;
  align-items: center;
}
.mut-card {
  background: var(--obsidian);
  color: var(--bone);
  border: 1.5px solid var(--ink);
  padding: 22px;
}
.mut-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-bottom: 1.5px solid var(--hextech);
  padding-bottom: 14px;
  margin-bottom: 14px;
}
.mut-ovr {
  font-family: var(--font-display);
  font-size: 3.3rem;
  line-height: 0.85;
  color: var(--hextech);
}
.mut-name {
  font-family: var(--font-display);
  font-size: 2.2rem;
  line-height: 0.96;
  text-transform: uppercase;
}
.mut-stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin: 14px 0;
  font-family: var(--font-mono);
  font-size: 11px;
  color: rgba(245, 241, 232, 0.7);
}
.mut-stat {
  border-top: 1px solid rgba(255, 255, 255, 0.16);
  padding-top: 8px;
}
.mut-stat strong {
  display: block;
  font-family: var(--font-display);
  font-size: 1.4rem;
  color: var(--bone);
}

.award-stack { display: flex; flex-direction: column; gap: 14px; }
.award-row {
  border-left: 3px solid var(--ink);
  padding: 2px 0 2px 16px;
}
.ar-title {
  font-family: var(--font-display);
  font-size: 1.3rem;
  text-transform: uppercase;
}
.ar-body { margin: 4px 0 0; font-size: 0.92rem; line-height: 1.46; color: var(--muted); }

/* AI Profile Guess intake table & Yearbook grid */
.profile-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 14px 24px;
  border-top: 1px solid var(--rule-strong);
  border-bottom: 1px solid var(--rule-strong);
  padding: 18px 0;
}
.pf-field { display: flex; flex-direction: column; gap: 3px; }
.pf-lbl {
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
}
.pf-val { font-size: 0.98rem; font-weight: 700; line-height: 1.32; }
.deduction-note {
  border-left: 3px solid var(--tangerine);
  padding: 4px 0 4px 16px;
  font-size: 0.98rem;
  line-height: 1.52;
  color: var(--muted);
  max-width: 780px;
}

.yb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 18px;
}
.yb-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  padding: 20px 22px;
  background: #fbf9f4;
  border: 1px solid var(--rule);
  border-top: 3px solid var(--ink);
}
.yb-card[hidden] { display: none; }
.yb-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.07em;
}
.yb-sec { color: var(--crimson); font-weight: 700; }
.yb-vote { color: var(--muted); border: 1px solid var(--rule); padding: 2px 6px; }
.yb-cat {
  font-family: var(--font-display);
  font-size: 1.5rem;
  line-height: 1.02;
  text-transform: uppercase;
  margin: 4px 0 0;
}
.yb-winner {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  background: var(--bone-2);
  border: 1px solid var(--rule);
}
.yb-winner:hover { border-color: var(--ink); background: #fff; }
.yb-wname { font-family: var(--font-display); font-size: 1.35rem; text-transform: uppercase; line-height: 1; }
.yb-blurb { margin: 0; font-size: 0.9rem; line-height: 1.48; color: var(--muted); }
.yb-ru {
  padding-top: 8px;
  border-top: 1px solid var(--rule);
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--muted);
  display: flex;
  justify-content: space-between;
}
.yb-ru a { color: var(--ink); font-weight: 600; }
.yb-ru a:hover { text-decoration: underline; }

/* Bottom Nav */
.deck-nav {
  flex-shrink: 0;
  position: relative;
  z-index: 40;
  background: rgba(17, 18, 20, 0.96);
  color: var(--bone);
  border-top: 1px solid rgba(255, 255, 255, 0.12);
  padding: 11px 28px calc(11px + env(safe-area-inset-bottom, 0px));
}
.deck-nav-inner {
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.nav-btn {
  appearance: none;
  background: transparent;
  color: var(--bone);
  border: 1px solid rgba(245, 241, 232, 0.35);
  padding: 8px 16px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
}
.nav-btn.primary { background: var(--tangerine); color: var(--ink); border-color: var(--tangerine); font-weight: 700; }
.nav-btn:disabled { opacity: 0.3; cursor: not-allowed; }
.nav-counter { font-family: var(--font-mono); font-size: 11.5px; opacity: 0.78; white-space: nowrap; }

/* Queue breakdown cards & tabs */
.q-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px;
}
.q-card {
  border: 1px solid rgba(200, 170, 110, 0.34);
  background: rgba(255, 255, 255, 0.03);
  padding: 12px 14px;
}
.qc-lbl {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--hextech);
}
.qc-big {
  margin-top: 4px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.qc-games {
  font-family: var(--font-display);
  font-size: 1.75rem;
  line-height: 1;
  color: var(--bone);
}
.qc-wr {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 700;
}
.qc-sub {
  margin-top: 6px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: rgba(245, 241, 232, 0.72);
  line-height: 1.45;
}
.q-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.q-tab {
  appearance: none;
  background: transparent;
  color: var(--muted);
  border: 1px solid var(--rule);
  padding: 5px 11px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  cursor: pointer;
}
.q-tab:hover { border-color: var(--ink); color: var(--ink); }
.q-tab.active { background: var(--ink); color: var(--bone); border-color: var(--ink); }
.q-pane[hidden] { display: none; }

/* Pokémon Slide & Compare Page */
.poke-types { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0 14px; }
.poke-type {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  padding: 3px 9px;
  border: 1.5px solid var(--ink);
  background: var(--bone-2);
}
.poke-meta-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  border-top: 1px solid var(--rule);
  border-bottom: 1px solid var(--rule);
  padding: 14px 0;
  margin: 14px 0;
}
.cmp-pickers {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 14px;
  align-items: center;
  padding: 20px 0;
}
.cmp-select {
  width: 100%;
  padding: 10px 12px;
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 700;
  background: #fff;
  color: var(--ink);
  border: 1.5px solid var(--ink);
}
.cmp-vs {
  font-family: var(--font-display);
  font-size: 1.8rem;
  color: var(--crimson);
}
.cmp-cards {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  margin-bottom: 24px;
}
.cmp-card {
  padding: 18px;
  background: #fbf9f4;
  border: 1px solid var(--rule);
  border-top: 3px solid var(--tangerine);
  display: flex;
  align-items: center;
  gap: 14px;
}
.cmp-card.b { border-top-color: var(--jojo); }
.cmp-body {
  display: grid;
  grid-template-columns: 300px 1fr;
  gap: 28px;
  align-items: start;
}
.tug-row { margin-bottom: 14px; }
.tug-hdr {
  display: flex;
  justify-content: space-between;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  margin-bottom: 5px;
}
.tug-track {
  display: flex;
  height: 10px;
  background: var(--bone-2);
  border: 1px solid var(--rule);
  overflow: hidden;
}
.tug-a { background: var(--tangerine); }
.tug-b { background: var(--jojo); }
.chem-box {
  margin-top: 20px;
  padding: 18px 20px;
  background: var(--obsidian);
  color: var(--bone);
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 14px;
}
.chem-cell strong {
  display: block;
  font-family: var(--font-display);
  font-size: 1.9rem;
  color: var(--hextech);
  line-height: 1;
}
.chem-cell span {
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  opacity: 0.72;
}

.hide-mobile { display: inline-flex; }
.show-mobile { display: none; }

@media (max-width: 880px) {
  .hero-split, .art-split, .jojo-split, .mut-layout, .cmp-body { grid-template-columns: 1fr; }
  .ledger-strip { grid-template-columns: repeat(2, 1fr); }
  .slides-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
body.full-view .slides-stage {
  flex: none;
  overflow: visible;
}
.slide { padding: 24px 18px 34px; }
}
@media (max-width: 680px) {
  .hide-mobile { display: none !important; }
  .show-mobile { display: inline-flex !important; }
  .index-wrap { padding: 18px 16px 64px; }
  .deck-topbar { padding: calc(8px + env(safe-area-inset-top, 0px)) 14px 8px; }
  .topbar-row { gap: 6px; font-size: 10.5px; }
  .top-btn { padding: 4px 8px; font-size: 10px; white-space: nowrap; }
  .top-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 135px; }
  .slides-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
body.full-view .slides-stage {
  flex: none;
  overflow: visible;
}
.slide { padding: 18px 16px 28px; }
  .slide-inner { gap: 16px; }
  .p-giant { font-size: clamp(2.7rem, 12vw, 4.2rem); }
  .p-h2 { font-size: clamp(1.6rem, 7vw, 2.3rem); }
  .p-lead { font-size: 0.96rem; }
  .art-frame.cover-portrait { max-width: 240px !important; margin: 0 auto !important; justify-self: center !important; }
  .stat-row { grid-template-columns: 1fr 1fr; }
  .si-val { font-size: 1.7rem; }
  .deck-nav { padding: 9px 14px calc(10px + env(safe-area-inset-bottom, 0px)); }
  .nav-btn { padding: 7px 12px; font-size: 11px; }
  .cmp-pickers, .cmp-cards, .chem-box { grid-template-columns: 1fr; }
  .cmp-vs { text-align: center; }
  .yb-grid { grid-template-columns: 1fr; }
  .ledger-row { grid-template-columns: 1fr auto; gap: 6px; }
  .ledger-row .lr-meta { grid-column: 1 / -1; }
}
`;

const DECK_JS = `
(function () {
  const slides = Array.from(document.querySelectorAll(".slide"));
  const segs = Array.from(document.querySelectorAll(".progress-seg"));
  const prevBtn = document.getElementById("prevBtn");
  const nextBtn = document.getElementById("nextBtn");
  const counter = document.getElementById("slideCounter");
  const modeBtn = document.getElementById("modeToggle");
  const fullInline = document.getElementById("fullViewInline");
  if (!slides.length) return;
  let current = 0;

  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function animateNums(slide) {
    if (reducedMotion || !slide) return;
    slide.querySelectorAll(".si-val, .mut-ovr").forEach((el) => {
      const raw = el.getAttribute("data-orig") || el.textContent.trim();
      el.setAttribute("data-orig", raw);
      const m = raw.match(/^([\d,]+(?:\.\d+)?)(.*)$/);
      if (!m) return;
      const target = parseFloat(m[1].replace(/,/g, ""));
      if (!Number.isFinite(target) || target === 0) return;
      const suffix = m[2] || "";
      const decimals = m[1].includes(".") ? m[1].split(".")[1].length : 0;
      const useComma = m[1].includes(",");
      const start = performance.now();
      const dur = 420;
      function step(now) {
        const p = Math.min(1, (now - start) / dur);
        const eased = 1 - Math.pow(1 - p, 3);
        const cur = target * eased;
        const formatted = decimals > 0 ? cur.toFixed(decimals) : (useComma ? Math.round(cur).toLocaleString("en-US") : String(Math.round(cur)));
        el.textContent = formatted + suffix;
        if (p < 1) requestAnimationFrame(step);
        else el.textContent = raw;
      }
      requestAnimationFrame(step);
    });
  }

  function show(idx) {
    current = Math.max(0, Math.min(slides.length - 1, idx));
    slides.forEach((s, i) => {
      const isCur = i === current;
      s.classList.toggle("active", isCur);
      if (isCur) s.scrollTop = 0;
    });
    segs.forEach((seg, i) => {
      seg.classList.toggle("active", i === current);
      seg.classList.toggle("done", i < current);
    });
    const curTitle = slides[current]?.getAttribute("data-title") || "";
    if (counter) counter.textContent = (current + 1) + " / " + slides.length + (curTitle ? " · " + curTitle : "");
    if (prevBtn) prevBtn.disabled = current === 0;
    if (nextBtn) nextBtn.textContent = current === slides.length - 1 ? "Back to Start ↺" : "Next Slide →";
    const activeSlide = slides[current];
    if (activeSlide) {
      const theme = Array.from(activeSlide.classList).find((c) => c.startsWith("s-")) || "s-bone";
      document.body.className = (document.body.classList.contains("full-view") ? "full-view " : "") + theme + "-bg";
      const texEl = document.getElementById("bgTex");
      if (texEl) {
        const isDark = theme === "s-navy" || theme === "s-jojo" || theme === "s-obsidian" || theme === "s-pine";
        const url = isDark ? texEl.getAttribute("data-dark") : texEl.getAttribute("data-light");
        if (url) texEl.style.backgroundImage = 'url("' + url + '")';
      }
      document.dispatchEvent(new CustomEvent("glamer:theme", { detail: { theme } }));
      const kind = activeSlide.getAttribute("data-slide-kind") || "slide";
      document.dispatchEvent(new CustomEvent("glamer:slide", { detail: { index: current, kind } }));
      animateNums(activeSlide);
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // Spotify-style left/right edge tap zones on the slide stage
  const stage = document.querySelector(".slides-stage");
  stage?.addEventListener("click", (e) => {
    if (document.body.classList.contains("full-view")) return;
    if (window.getSelection && String(window.getSelection()).length > 0) return;
    if (e.target.closest("a, button, input, select, .mut-card, [data-no-tap]")) return;
    const x = e.clientX;
    if (x < window.innerWidth * 0.28) prev();
    else if (x > window.innerWidth * 0.32) next();
  });

  // Client-side PNG Trading Card exporter (1080x1350 Discord/IG ready, with embedded portrait)
  const dlBtn = document.getElementById("downloadCardBtn");
  dlBtn?.addEventListener("click", () => {
    const card = document.querySelector(".mut-card");
    if (!card) return;
    const d = card.dataset;
    const c = document.createElement("canvas");
    c.width = 1080; c.height = 1350;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#111214"; ctx.fillRect(0, 0, 1080, 1350);
    ctx.strokeStyle = "#c8aa6e"; ctx.lineWidth = 6; ctx.strokeRect(48, 48, 984, 1254);
    ctx.fillStyle = "#c8aa6e"; ctx.font = "700 26px monospace"; ctx.fillText("GLAMER 2026 WRAPPED", 96, 122);
    ctx.fillStyle = "#c8aa6e"; ctx.font = "700 180px Impact, sans-serif"; ctx.fillText(d.ovr || "90", 92, 310);
    ctx.fillStyle = "#16a34a"; ctx.font = "700 24px monospace"; ctx.fillText("2026 GLAMER OVR  ·  SEATTLE, WA", 96, 355);

    // Draw custom risograph portrait in top-right if loaded
    const portraitEl = card.querySelector("img.portrait-ico");
    if (portraitEl && portraitEl.complete && portraitEl.naturalWidth > 0) {
      ctx.save();
      ctx.strokeStyle = "#c8aa6e";
      ctx.lineWidth = 4;
      ctx.strokeRect(752, 152, 232, 232);
      ctx.drawImage(portraitEl, 756, 156, 224, 224);
      ctx.restore();
    }

    ctx.fillStyle = "#f5f1e8"; ctx.font = "700 108px Impact, sans-serif"; ctx.fillText((d.name || "").toUpperCase(), 96, 495);
    ctx.fillStyle = "#f07427"; ctx.font = "700 28px monospace"; ctx.fillText((d.stand || "").toUpperCase(), 96, 548);
    ctx.strokeStyle = "rgba(200,170,110,0.45)"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(96, 590); ctx.lineTo(984, 590); ctx.stroke();
    const cells = [
      ["MESSAGES", d.msgs || "0"],
      ["LOL GAMES", d.games || "0"],
      [d.slot3lbl || "TOP CHAMP", d.slot3val || "-"],
      [d.slot4lbl || "? PINGS", d.slot4val || "0"],
    ];
    cells.forEach(([lbl, val], i) => {
      const col = i % 2, row = Math.floor(i / 2);
      const x = 96 + col * 455, y = 665 + row * 190;
      ctx.fillStyle = "rgba(245,241,232,0.58)"; ctx.font = "700 22px monospace"; ctx.fillText(lbl, x, y);
      ctx.fillStyle = "#f5f1e8"; ctx.font = "700 72px Impact, sans-serif"; ctx.fillText(val, x, y + 76);
    });
    ctx.strokeStyle = "rgba(255,255,255,0.18)"; ctx.beginPath(); ctx.moveTo(96, 1045); ctx.lineTo(984, 1045); ctx.stroke();
    ctx.fillStyle = "rgba(245,241,232,0.86)"; ctx.font = "500 30px sans-serif";
    const words = (d.toast || "").split(" ");
    let line = "", yy = 1105;
    for (const word of words) {
      const test = line ? line + " " + word : word;
      if (ctx.measureText(test).width > 888) { ctx.fillText(line, 96, yy); line = word; yy += 42; }
      else line = test;
    }
    if (line) ctx.fillText(line, 96, yy);
    const a = document.createElement("a");
    a.download = (d.slug || "glamer") + "-2026-wrapped.png";
    a.href = c.toDataURL("image/png");
    a.click();
  });
  const next = () => show(current === slides.length - 1 ? 0 : current + 1);
  const prev = () => { if (current > 0) show(current - 1); };
  prevBtn?.addEventListener("click", prev);
  nextBtn?.addEventListener("click", next);
  segs.forEach((seg, i) => seg.addEventListener("click", () => show(i)));

  function toggleFull() {
    const isFull = document.body.classList.toggle("full-view");
    if (modeBtn) modeBtn.textContent = isFull ? "Poster Mode" : "Full Scroll";
  }
  modeBtn?.addEventListener("click", toggleFull);
  fullInline?.addEventListener("click", toggleFull);

  document.addEventListener("keydown", (e) => {
    if (document.body.classList.contains("full-view")) return;
    if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); next(); }
    else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); prev(); }
  });

  let touchX = null;
  document.addEventListener("touchstart", (e) => { if (e.touches.length === 1) touchX = e.touches[0].clientX; }, { passive: true });
  document.addEventListener("touchend", (e) => {
    if (touchX === null || document.body.classList.contains("full-view")) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 48) { if (dx < 0) next(); else prev(); }
  }, { passive: true });

  // Queue tabs on Champion Pool slide (prevent tap-zone flip)
  document.querySelectorAll(".q-tabs").forEach((bar) => {
    const scope = bar.closest(".slide");
    if (!scope) return;
    const tabs = Array.from(bar.querySelectorAll(".q-tab"));
    const panes = Array.from(scope.querySelectorAll(".q-pane"));
    tabs.forEach((t) => t.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = t.getAttribute("data-qtab");
      tabs.forEach((x) => x.classList.toggle("active", x === t));
      panes.forEach((pn) => { pn.hidden = pn.getAttribute("data-qpane") !== target; });
    }));
  });

  show(0);
})();
`;

const INDEX_JS = `
(function () {
  const cards = Array.from(document.querySelectorAll(".glamer-card"));
  const pills = Array.from(document.querySelectorAll(".pill-btn"));
  const search = document.getElementById("rosterSearch");
  let activeTier = "all";
  function apply() {
    const q = (search ? search.value : "").trim().toLowerCase();
    cards.forEach((c) => {
      const okTier = activeTier === "all" || c.getAttribute("data-tier") === activeTier;
      const okQ = !q || (c.getAttribute("data-search") || "").includes(q);
      c.hidden = !(okTier && okQ);
    });
  }
  pills.forEach((p) => p.addEventListener("click", () => {
    activeTier = p.getAttribute("data-filter") || "all";
    pills.forEach((x) => x.classList.toggle("active", x === p));
    apply();
  }));
  search?.addEventListener("input", apply);

  // Hall of Madness queue filter tabs
  const madBtns = Array.from(document.querySelectorAll("[data-mad-q]"));
  const madCards = Array.from(document.querySelectorAll(".mad-card[data-mad-bucket]"));
  function applyMad(bucket) {
    madBtns.forEach((b) => b.classList.toggle("active", b.getAttribute("data-mad-q") === bucket));
    madCards.forEach((c) => { c.hidden = c.getAttribute("data-mad-bucket") !== bucket; });
  }
  madBtns.forEach((b) => b.addEventListener("click", () => applyMad(b.getAttribute("data-mad-q"))));
  if (madBtns.length) applyMad("solo");
})();
`;

const BG_FX_JS = `
(function () {
  const canvas = document.getElementById("bgCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let fxEnabled = !reduced;
  let theme = document.body.getAttribute("data-bg-theme") || "s-bone";
  let w = 0, h = 0, dpr = 1;
  const mouse = { x: -9999, y: -9999, vx: 0, vy: 0, active: false };
  const ripples = [];

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener("resize", resize);

  window.addEventListener("pointermove", (e) => {
    mouse.vx = e.clientX - mouse.x;
    mouse.vy = e.clientY - mouse.y;
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    mouse.active = true;
  }, { passive: true });
  window.addEventListener("pointerleave", () => { mouse.active = false; }, { passive: true });

  document.addEventListener("glamer:theme", (e) => {
    if (e.detail && e.detail.theme) theme = e.detail.theme;
  });

  const fxBtn = document.getElementById("fxToggle");
  if (fxBtn) {
    fxBtn.textContent = fxEnabled ? "FX: On" : "FX: Off";
    fxBtn.addEventListener("click", () => {
      fxEnabled = !fxEnabled;
      fxBtn.textContent = fxEnabled ? "FX: On" : "FX: Off";
      if (!fxEnabled) ctx.clearRect(0, 0, w, h);
    });
  }

  // Persistent particle pools
  const raindrops = Array.from({ length: 85 }, () => ({
    x: Math.random() * 1600,
    y: Math.random() * 1000,
    len: 14 + Math.random() * 20,
    spd: 5.5 + Math.random() * 4.5,
  }));
  const motes = Array.from({ length: 42 }, () => ({
    x: Math.random() * 1600,
    y: Math.random() * 1000,
    r: 1.5 + Math.random() * 2.5,
    spd: 0.25 + Math.random() * 0.45,
    phase: Math.random() * Math.PI * 2,
  }));
  const jojoStars = Array.from({ length: 18 }, (_, i) => ({
    x: Math.random() * 1600,
    y: Math.random() * 1000,
    s: 8 + Math.random() * 12,
    spd: 0.2 + Math.random() * 0.35,
    isKata: i % 3 === 0,
  }));
  const navyNodes = Array.from({ length: 34 }, () => ({
    x: Math.random() * 1600,
    y: Math.random() * 1000,
    vx: (Math.random() - 0.5) * 0.3,
    vy: (Math.random() - 0.5) * 0.3,
  }));

  function drawStar(cx, cy, r) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rad = i % 2 === 0 ? r : r * 0.42;
      const x = cx + Math.cos(a) * rad;
      const y = cy + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  let t = 0;
  function frame() {
    requestAnimationFrame(frame);
    if (!fxEnabled || document.body.classList.contains("full-view")) return;
    t += 0.016;
    ctx.clearRect(0, 0, w, h);

    if (theme === "s-bone") {
      // Interactive risograph halftone dot field + subtle print registration marks
      const gap = 30;
      for (let x = gap / 2; x < w; x += gap) {
        for (let y = gap / 2; y < h; y += gap) {
          const dx = x - mouse.x;
          const dy = y - mouse.y;
          const dist = Math.hypot(dx, dy);
          const wave = Math.sin(x * 0.012 + t * 0.9) * Math.cos(y * 0.012 - t * 0.6);
          let r = 0.85 + Math.max(0, wave) * 0.45;
          let alpha = 0.09;
          if (mouse.active && dist < 170) {
            const k = 1 - dist / 170;
            r += k * 2.1;
            alpha += k * 0.16;
          }
          ctx.fillStyle = "rgba(21,20,18," + alpha.toFixed(3) + ")";
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Corner print crop marks with subtle parallax
      const px = mouse.active ? ((mouse.x / w) - 0.5) * 8 : 0;
      const py = mouse.active ? ((mouse.y / h) - 0.5) * 8 : 0;
      ctx.strokeStyle = "rgba(240,116,39,0.28)";
      ctx.lineWidth = 1;
      [[28, 72], [w - 28, 72], [28, h - 72], [w - 28, h - 72]].forEach(([cx, cy]) => {
        ctx.beginPath();
        ctx.moveTo(cx + px - 8, cy + py); ctx.lineTo(cx + px + 8, cy + py);
        ctx.moveTo(cx + px, cy + py - 8); ctx.lineTo(cx + px, cy + py + 8);
        ctx.stroke();
      });
    } else if (theme === "s-mist") {
      // Seattle PNW rain deflecting gently around cursor umbrella
      ctx.strokeStyle = "rgba(16,42,29,0.16)";
      ctx.lineWidth = 1.1;
      for (const r of raindrops) {
        r.y += r.spd;
        r.x -= 0.9;
        if (mouse.active) {
          const dx = r.x - mouse.x;
          const dy = r.y - mouse.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 110 && dist > 1) {
            r.x += (dx / dist) * 2.8;
            r.y += (dy / dist) * 1.2;
          }
        }
        if (r.y > h + 20) { r.y = -20; r.x = Math.random() * (w + 120); }
        if (r.x < -20) r.x = w + 20;
        ctx.beginPath();
        ctx.moveTo(r.x, r.y);
        ctx.lineTo(r.x - 2.2, r.y + r.len);
        ctx.stroke();
      }
    } else if (theme === "s-jojo") {
      // Subtle Araki radial speed-lines focusing softly toward cursor + floating stars/ゴ
      const fx = mouse.active ? mouse.x : w * 0.78;
      const fy = mouse.active ? mouse.y : h * 0.35;
      ctx.strokeStyle = "rgba(232,197,71,0.08)";
      ctx.lineWidth = 1;
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2 + t * 0.04;
        ctx.beginPath();
        ctx.moveTo(fx + Math.cos(a) * 190, fy + Math.sin(a) * 190);
        ctx.lineTo(fx + Math.cos(a) * 1200, fy + Math.sin(a) * 1200);
        ctx.stroke();
      }
      for (const st of jojoStars) {
        st.y -= st.spd;
        if (st.y < -30) { st.y = h + 30; st.x = Math.random() * w; }
        if (st.isKata) {
          ctx.fillStyle = "rgba(244,63,94,0.16)";
          ctx.font = "700 " + Math.round(st.s * 1.3) + "px sans-serif";
          ctx.fillText("ゴ", st.x, st.y);
        } else {
          ctx.strokeStyle = "rgba(232,197,71,0.18)";
          ctx.lineWidth = 1;
          drawStar(st.x, st.y, st.s * 0.65);
        }
      }
    } else if (theme === "s-obsidian") {
      // Blonde vinyl micro-grooves + interactive soundwave ribbons
      const rows = 9;
      for (let r = 0; r < rows; r++) {
        const baseY = (h / (rows + 1)) * (r + 1);
        ctx.strokeStyle = r % 2 === 0 ? "rgba(22,163,74,0.12)" : "rgba(240,116,39,0.10)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let x = 0; x <= w; x += 24) {
          const d = mouse.active ? Math.hypot(x - mouse.x, baseY - mouse.y) : 999;
          const pull = d < 180 ? Math.sin((1 - d / 180) * Math.PI) * 18 : 0;
          const y = baseY + Math.sin(x * 0.008 + t + r) * 6 + pull;
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    } else if (theme === "s-navy") {
      // Madden yard-lines + Hextech gold tactical constellation
      ctx.strokeStyle = "rgba(200,170,110,0.06)";
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 80) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      }
      for (const n of navyNodes) {
        n.x += n.vx; n.y += n.vy;
        if (n.x < 0 || n.x > w) n.vx *= -1;
        if (n.y < 0 || n.y > h) n.vy *= -1;
        ctx.fillStyle = "rgba(200,170,110,0.32)";
        ctx.beginPath(); ctx.arc(n.x, n.y, 1.8, 0, Math.PI * 2); ctx.fill();
        if (mouse.active) {
          const dist = Math.hypot(n.x - mouse.x, n.y - mouse.y);
          if (dist < 185) {
            ctx.strokeStyle = "rgba(200,170,110," + ((1 - dist / 185) * 0.35).toFixed(3) + ")";
            ctx.beginPath(); ctx.moveTo(n.x, n.y); ctx.lineTo(mouse.x, mouse.y); ctx.stroke();
          }
        }
      }
    } else if (theme === "s-tangerine") {
      // Subtle ambient ? ping radar rings (click anywhere to drop a "?" ping!)
      if (Math.random() < 0.015) {
        ripples.push({ x: Math.random() * w, y: Math.random() * h, r: 4, alpha: 0.35, kind: "ping" });
      }
    } else if (theme === "s-pine") {
      // Calm botanical mist motes drifting upward
      for (const m of motes) {
        m.y -= m.spd;
        m.x += Math.sin(t + m.phase) * 0.3;
        if (mouse.active) {
          const dx = m.x - mouse.x;
          const dy = m.y - mouse.y;
          const d = Math.hypot(dx, dy);
          if (d < 120 && d > 1) { m.x += (dx / d) * 1.6; m.y += (dy / d) * 1.6; }
        }
        if (m.y < -10) { m.y = h + 10; m.x = Math.random() * w; }
        ctx.fillStyle = "rgba(134,239,172,0.18)";
        ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Render click / ambient ripples across all themes
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.r += 2.6;
      rp.alpha -= 0.014;
      if (rp.alpha <= 0) { ripples.splice(i, 1); continue; }
      const stroke = theme === "s-tangerine" || theme === "s-bone" || theme === "s-mist"
        ? "rgba(21,20,18," + rp.alpha.toFixed(3) + ")"
        : "rgba(232,197,71," + rp.alpha.toFixed(3) + ")";
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
      ctx.stroke();
      if (rp.kind === "ping" && rp.r < 48) {
        ctx.fillStyle = stroke;
        ctx.font = "700 18px IBM Plex Mono,monospace";
        ctx.textAlign = "center";
        ctx.fillText("?", rp.x, rp.y + 6);
      }
    }
  }

  requestAnimationFrame(frame);
})();
`;

const SFX_JS = `
(function () {
  const btn = document.getElementById("sfxToggle");
  if (!btn) return;
  let enabled = false;
  let ctx = null;
  let first = true;

  function ensureCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctx = new AC();
    }
    if (ctx && ctx.state === "suspended") ctx.resume();
  }

  function tone(freq, dur, startOffset, vol, type) {
    if (!ctx) return;
    const now = ctx.currentTime + (startOffset || 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || "sine";
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(vol || 0.05, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  function playKind(kind) {
    if (!enabled) return;
    ensureCtx();
    if (!ctx) return;
    if (kind === "ping") {
      // Classic upward 2-tone ?-ping chime
      tone(880, 0.12, 0, 0.06, "triangle");
      tone(1320, 0.22, 0.08, 0.065, "triangle");
    } else if (kind === "pokemon") {
      // Retro handheld 3-note arpeggio
      tone(523.25, 0.11, 0, 0.05, "square");
      tone(659.25, 0.11, 0.09, 0.045, "square");
      tone(783.99, 0.22, 0.18, 0.05, "square");
    } else if (kind === "finale") {
      tone(261.63, 0.38, 0, 0.045, "sine");
      tone(329.63, 0.38, 0.05, 0.04, "sine");
      tone(392.0, 0.45, 0.1, 0.045, "sine");
    } else {
      // Subtle paper-tick slide flip
      tone(420, 0.045, 0, 0.035, "triangle");
    }
  }

  btn.addEventListener("click", () => {
    enabled = !enabled;
    btn.textContent = enabled ? "SFX: On" : "SFX: Off";
    if (enabled) playKind("slide");
  });

  document.addEventListener("glamer:slide", (e) => {
    if (first) { first = false; return; }
    playKind(e.detail?.kind || "slide");
  });
})();
`;

fs.writeFileSync(path.join(SITE_DIR, "styles.css"), SHARED_CSS.trim() + "\n");
fs.writeFileSync(path.join(SITE_DIR, "deck.js"), DECK_JS.trim() + "\n");
fs.writeFileSync(path.join(SITE_DIR, "index.js"), INDEX_JS.trim() + "\n");
fs.writeFileSync(path.join(SITE_DIR, "bg-fx.js"), BG_FX_JS.trim() + "\n");
fs.writeFileSync(path.join(SITE_DIR, "sfx.js"), SFX_JS.trim() + "\n");

const FONTS_LINK = `<link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anton&family=IBM+Plex+Mono:wght@400;600;700&family=Space+Grotesk:wght@400;600;700&display=swap" />`;

const CARD_ACCENTS = ["#f07427", "#1a163d", "#102a1d", "#c82829", "#16a34a", "#b48a3e"];

// Build all 36 individual Wrapped decks
for (let pIdx = 0; pIdx < stats.people.length; pIdx++) {
  const p = stats.people[pIdx];
  const nextPerson = stats.people[(pIdx + 1) % stats.people.length];
  const ins = insights[p.slug];
  const d = p.discord;
  const l = p.lol;
  const showDiscord = Boolean(d && d.totalMessages >= 5 && ins.discordInsight);
  const showLol = Boolean(l && ins.lolInsight);
  const { ovr, axes } = computeStandAndOvr(p);
  const myCrazy = crazyGames.perPerson[p.slug] || [];
  const topChampName = l?.topChampions?.[0]?.name;

  const slides: string[] = [];

  // 1. COVER — Calm Bone Zine Cover + Hero Risograph Print
  slides.push(`
    <section class="slide s-bone" data-title="Cover">
      <div class="slide-inner">
        <div class="art-split">
          <div>
            <div class="hero-tag">${esc(ins.archetype)}</div>
            <h1 class="p-giant">${esc(p.displayName)}</h1>
            <p class="p-lead" style="margin-top:14px;">${esc(ins.archetypeTagline)}</p>
            <p style="margin:10px 0 0;font-size:0.96rem;line-height:1.52;color:var(--muted);max-width:560px;">${esc(ins.yearInOneSentence)}</p>
          </div>
          <div class="art-frame cover-portrait" style="background:var(--bone-2);max-width:390px;justify-self:end;width:100%;">
            <img src="./assets/portraits/${esc(p.slug)}.jpg?v=17" alt="${esc(p.displayName)} custom 2026 risograph portrait" style="aspect-ratio:1/1;object-fit:cover;" />
            <div class="hero-art-cap" style="padding:5px 2px 0;">
              <span>${esc(p.displayName)} · 2026 PORTRAIT</span>
              <span>OVR ${ovr}</span>
            </div>
          </div>
        </div>
        <div class="stat-row">
          ${d ? `<div class="stat-item"><div class="si-val">${fmtNum(d.totalMessages)}</div><div class="si-lbl">Discord Msgs (#${d.serverRank})</div></div>` : ""}
          ${l ? `<div class="stat-item"><div class="si-val">${fmtNum(l.totalGames)}</div><div class="si-lbl">LoL Games (${l.totalHoursPlayed}h)</div></div>` : ""}
          ${l ? `<div class="stat-item"><div class="si-val">${l.totalGrayScreenHours}h</div><div class="si-lbl">Gray Screen (#${l.serverGrayScreenRank})</div></div>` : ""}
          ${l ? `<div class="stat-item"><div class="si-val">${fmtNum(l.pings.enemyMissing)}</div><div class="si-lbl">“?” Pings (#${l.pings.serverQuestionPingRank})</div></div>` : ""}
        </div>
        <div class="p-foot">
          <span>GLAMER 2026 WRAPPED</span>
          <span>USE ← / → TO NAVIGATE</span>
        </div>
      </div>
    </section>
  `);

  // 2. SEATTLE DISCORD RHYTHM — Soft PNW Mist + Seattle Botanical Print
  if (showDiscord) {
    slides.push(`
      <section class="slide s-mist" data-title="Discord">
        <div class="slide-inner">
          <div class="p-bar">
            <span>SEATTLE FORECAST // OVERCAST &amp; POSTING</span>
            <span>#${d.serverRank} OF ${d.serverTotalChatters} CHATTERS</span>
          </div>
          <div class="art-split" style="grid-template-columns:1.25fr 0.75fr;">
            <div>
              <h2 class="p-h2">${fmtNum(d.totalMessages)} messages in 2026.</h2>
              <p class="p-lead" style="margin-top:8px;opacity:0.86;">${d.shareOfServerPct}% of the Glitter Boys archive across ${d.activeDays} active days — peaking in ${esc(d.peakMonth.label)} (${fmtNum(d.peakMonth.count)} msgs) around ${fmtHourPt(d.peakHourPt)} PT.</p>
            </div>
            <div class="art-frame" style="border-color:rgba(16,42,29,0.28);">
              <img src="${esc(slideArtSrc(p.slug, "chat", "./assets/seattle-pnw.jpg"))}" alt="${esc(p.displayName)} Seattle chat rhythm illustration" />
            </div>
          </div>
          <div class="two-col">
            <div class="chart-box" style="border-color:rgba(16,42,29,0.25);">
              <div class="chart-hdr"><span>Monthly Cadence</span><span>Peak: ${esc(d.peakMonth.label)}</span></div>
              ${renderBarsSvg(d.monthlyCounts, "#8fa899", "#102a1d", "#102a1d")}
            </div>
            <div class="chart-box" style="border-color:rgba(16,42,29,0.25);">
              <div class="chart-hdr"><span>24h Seattle Clock (PT)</span><span>${d.nightOwlPct}% late-night</span></div>
              ${renderClockSvg(d.hourlyCounts, "#102a1d", "rgba(16,42,29,0.14)", "#102a1d")}
            </div>
          </div>
          <div class="p-foot">
            <span>${fmtNum(d.totalWords)} words · ${d.longestStreakDays}d streak</span>
            <span>Home channel: #${esc(d.topChannels[0]?.name ?? "general")}</span>
          </div>
        </div>
      </section>
    `);

    // 3. JOJO STAND USER × DISPENSARY — Royal Indigo + JoJo Motif Print + Radar
    slides.push(`
      <section class="slide s-jojo" data-title="Persona">
        <div class="slide-inner">
          <div class="p-bar" style="color:var(--jojo-gold);border-color:rgba(232,197,71,0.35);">
            <span>2026 PROFILE</span>
            <span>OVR ${ovr}</span>
          </div>
          <div class="jojo-split">
            <div>${renderStandRadarSvg(axes)}</div>
            <div>
              <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--jojo-gold);letter-spacing:0.08em;text-transform:uppercase;">Chat Persona</div>
              <h2 class="p-h2" style="color:var(--jojo-gold);margin-top:4px;">${esc(ins.discordInsight.chatPersona)}</h2>
              <p class="p-lead" style="margin-top:10px;font-size:0.98rem;opacity:0.9;">${esc(ins.discordInsight.vibeSummary)}</p>
              <div style="margin-top:14px;font-family:var(--font-mono);font-size:10px;color:rgba(245,241,232,0.65);text-transform:uppercase;letter-spacing:0.08em;">Terpene Profile / Obsessions</div>
              <div class="chips">
                ${(ins.discordInsight.topTopics || []).map((t: string) => `<span class="chip gold">${esc(t)}</span>`).join("")}
                ${(d.distinctiveWords || []).slice(0, 3).map((w: any) => `<span class="chip">${esc(w.word)} ×${w.count}</span>`).join("")}
              </div>
            </div>
            <div class="art-frame" style="border-color:rgba(232,197,71,0.35);">
              <img src="${esc(slideArtSrc(p.slug, "stand", "./assets/jojo-motif.jpg"))}" alt="${esc(p.displayName)} Stand emblem print" />
            </div>
          </div>
          <div class="p-foot" style="color:var(--jojo-gold);border-color:rgba(232,197,71,0.35);">
            <span>Top reply target: ${d.topRepliedTo[0] ? `${esc(d.topRepliedTo[0].name)} (${d.topRepliedTo[0].count})` : "Solo"}</span>
            <span>${fmtNum(d.allCapsCount)} ALL-CAPS · ${fmtNum(d.laughterCount)} laughs</span>
          </div>
        </div>
      </section>
    `);

    // 4. CAUGHT IN 4K • CASE FILE — Calm Bone Editorial Spread
    if (ins.discordInsight.chatExpose && ins.discordInsight.chatExpose.length > 0) {
      slides.push(`
        <section class="slide s-bone" data-title="Case File">
          <div class="slide-inner">
            <div class="p-bar">
              <span>CAUGHT IN 4K // CHAT EXPOSÉ</span>
              <span>ARCHIVE AUDIT</span>
            </div>
            <div>
              <h2 class="p-h2">The Case File on ${esc(p.displayName)}.</h2>
            </div>
            <div class="exhibit-list">
              ${ins.discordInsight.chatExpose
                .map(
                  (ex: any, i: number) => `
                <div class="exhibit-item">
                  <div class="ex-kicker">Exhibit 0${i + 1}</div>
                  <h3>${esc(ex.headline)}</h3>
                  <p>${esc(ex.body)}</p>
                </div>
              `,
                )
                .join("")}
            </div>
            <div class="p-foot">
              <span>Glitter Boys Discord Archive</span>
              <span>100% grounded in 2026 logs</span>
            </div>
          </div>
        </section>
      `);
    }

    // 5. VERBATIM RECEIPTS — Matte Obsidian × Frank Ocean Blonde Green
    if (ins.discordInsight.iconicQuotes && ins.discordInsight.iconicQuotes.length > 0) {
      slides.push(`
        <section class="slide s-obsidian" data-title="Quotes">
          <div class="slide-inner">
            <div class="p-bar" style="color:var(--blonde);border-color:rgba(22,163,74,0.4);">
              <span>VERBATIM 2026 RECEIPTS</span>
              <span>UNEDITED ARCHIVE</span>
            </div>
            <div class="quotes-wall">
              ${ins.discordInsight.iconicQuotes
                .map(
                  (q: any) => `
                <div class="q-block">
                  <p class="q-txt">“${esc(q.text)}”</p>
                  <div class="q-meta"><strong>#${esc(q.channel)} · ${esc(q.date)}</strong> — ${esc(q.caption)}</div>
                </div>
              `,
                )
                .join("")}
            </div>
            <div class="p-foot" style="color:var(--blonde);border-color:rgba(22,163,74,0.4);">
              <span>Verbatim from Discord</span>
              <span>Zero fabrication</span>
            </div>
          </div>
        </section>
      `);
    }
  }

  // 6. RIFT OVERVIEW — Deep Stadium Navy + Separated Queue Summary
  if (showLol) {
    const pQueues = queueStats.perPerson[p.slug] || {};
    const pRanked = queueStats.rankedByPerson?.[p.slug] || null;
    const qOrder = ["solo", "flex", "aram", "arena", "other"];
    const activeBuckets = qOrder.map((k) => pQueues[k]).filter(Boolean);

    const renderChampRows = (champs: any[], dark = false) =>
      champs
        .map(
          (c: any, idx: number) => `
        <div class="ledger-row" style="border-color:${dark ? "rgba(245,241,232,0.2)" : "var(--rule)"};">
          <span class="lr-champ">${champImgTag(c.name, 34)}<span>#${idx + 1} ${esc(c.name)}</span></span>
          <span class="lr-meta">${c.games}g · ${c.avgKills}/${c.avgDeaths}/${c.avgAssists} (${c.kda} KDA)</span>
          <span class="lr-wr" style="color:${c.winRate >= 52 ? (dark ? "#86efac" : "var(--pine)") : c.winRate <= 45 ? (dark ? "#fda4af" : "var(--crimson)") : "inherit"};">${c.winRate}% WR</span>
        </div>
      `,
        )
        .join("");

    slides.push(`
      <section class="slide s-navy" data-title="Rift Overview">
        <div class="slide-inner">
          <div class="p-bar" style="color:var(--hextech);border-color:rgba(200,170,110,0.35);">
            <span>SCOUT FOR LOL // QUEUE-SEPARATED 2026</span>
            <span>OVR ${ovr}</span>
          </div>
          <div class="art-split" style="grid-template-columns:1.15fr 0.85fr;">
            <div>
              <h2 class="p-h2" style="color:var(--hextech);">${l.totalHoursPlayed} hours on the Rift.</h2>
              <p class="p-lead" style="margin-top:10px;opacity:0.88;">${fmtNum(l.totalGames)} games across ${l.uniqueChampions} champions — broken down cleanly by queue so ARAM Mayhem &amp; Arena never distort Ranked.</p>
            </div>
            <div class="art-frame" style="border-color:rgba(200,170,110,0.35);">
              <img src="${esc(slideArtSrc(p.slug, "rift", "./assets/madden-rift.jpg"))}" alt="${esc(p.displayName)} Rift playbook emblem" />
            </div>
          </div>
          <div class="q-grid">
            ${activeBuckets
              .map((qb: any) => {
                const wrColor = qb.winRate >= 52 ? "#86efac" : qb.winRate <= 45 ? "#fda4af" : "var(--bone)";
                const extra =
                  qb.bucket === "arena"
                    ? `${qb.firstPlaces}× 1st · ${qb.avgPlacement ? `avg #${qb.avgPlacement}` : `${qb.kda} KDA`}`
                    : `${qb.kda} KDA · ${qb.grayScreenHours}h dead · ${fmtNum(qb.questionPings)} “?”`;
                return `
                  <div class="q-card">
                    <div class="qc-lbl">${esc(qb.label)}</div>
                    <div class="qc-big">
                      <span class="qc-games">${fmtNum(qb.games)}G</span>
                      <span class="qc-wr" style="color:${wrColor};">${qb.winRate}% WR</span>
                    </div>
                    <div class="qc-sub">${qb.wins}W–${qb.losses}L · ${qb.hours}h<br/>${extra}</div>
                  </div>
                `;
              })
              .join("")}
          </div>
          <div class="chart-box" style="border-color:rgba(200,170,110,0.28);">
            <div class="chart-hdr" style="color:var(--hextech);"><span>Games by Month (All Queues)</span><span>Peak: ${esc(l.peakMonth.label)} (${l.peakMonth.games})</span></div>
            ${renderBarsSvg(l.monthlyGames, "#2b3b5c", "#c8aa6e", "rgba(245,241,232,0.75)")}
          </div>
          <div class="p-foot" style="color:var(--hextech);border-color:rgba(200,170,110,0.35);">
            <span>${l.combat.pentaKills} Pentas · ${l.combat.quadraKills} Quadras</span>
            <span>${fmtNum(l.combat.kills)} kills · ${fmtNum(l.combat.deaths)} deaths</span>
          </div>
        </div>
      </section>
    `);

    // 6B–6E: DEDICATED PER-MODE SLIDES (omitted automatically when a player has too few games!)
    const modeSlides: { key: string; minGames: number; surface: string; kicker: string; dark: boolean }[] = [
      { key: "solo", minGames: 10, surface: "s-bone", kicker: "RANKED SOLO/DUO & RANKED // 2026", dark: false },
      { key: "flex", minGames: 10, surface: "s-pine", kicker: "RANKED FLEX // 2026", dark: true },
      { key: "aram", minGames: 15, surface: "s-obsidian", kicker: "ARAM & ARAM MAYHEM // 2026", dark: true },
      { key: "arena", minGames: 15, surface: "s-jojo", kicker: "ARENA 2v2v2v2 // 2026", dark: true },
    ];

    for (const ms of modeSlides) {
      const qb = pQueues[ms.key];
      if (!qb || qb.games < ms.minGames) continue;
      const isArena = ms.key === "arena";
      slides.push(`
        <section class="slide ${ms.surface}" data-title="${esc(qb.label)}">
          <div class="slide-inner">
            <div class="p-bar">
              <span>${ms.kicker}</span>
              <span>${qb.games} GAMES · ${qb.hours}H</span>
            </div>
            <div>
              <h2 class="p-h2">${esc(qb.label)}: ${qb.winRate}% WR.</h2>
              <p class="p-lead" style="margin-top:6px;opacity:0.82;">${qb.wins}W–${qb.losses}L across ${qb.uniqueChampions} champions${isArena && qb.avgPlacement ? ` · ${qb.firstPlaces} first-place finishes (avg #${qb.avgPlacement})` : ` · ${qb.kda} KDA (${qb.avgKills}/${qb.avgDeaths}/${qb.avgAssists})`}.</p>
            </div>
            <div class="stat-row">
              <div class="stat-item"><div class="si-val">${qb.games}</div><div class="si-lbl">Games (${qb.hours}h)</div></div>
              ${isArena
                ? `<div class="stat-item"><div class="si-val">${qb.firstPlaces}</div><div class="si-lbl">1st-Place Wins</div></div>
                   <div class="stat-item"><div class="si-val">${qb.avgPlacement ? `#${qb.avgPlacement}` : "-"}</div><div class="si-lbl">Avg Placement</div></div>`
                : `<div class="stat-item"><div class="si-val">${qb.grayScreenHours}h</div><div class="si-lbl">Gray Screen (${qb.grayScreenPct}%)</div></div>
                   <div class="stat-item"><div class="si-val">${fmtNum(qb.questionPings)}</div><div class="si-lbl">“?” Pings (${qb.pingsPerGame}/g)</div></div>`}
              <div class="stat-item"><div class="si-val">${isArena ? qb.kda : fmtNum(qb.controlWards)}</div><div class="si-lbl">${isArena ? "Overall KDA" : "Control Wards"}</div></div>
            </div>
            <div class="ledger">${renderChampRows(qb.topChampions, ms.dark)}</div>
            <div class="p-foot">
              <span>Best: ${qb.bestGame.kills}/${qb.bestGame.deaths}/${qb.bestGame.assists} ${esc(qb.bestGame.champion)} (${esc(qb.bestGame.date)})</span>
              <span>${qb.pentas > 0 ? `${qb.pentas} Pentakill${qb.pentas > 1 ? "s" : ""}` : `${qb.surrenderRate}% FF rate`}</span>
            </div>
          </div>
        </section>
      `);
    }

    // 7. PLAYSTYLE ROAST & RANKED POCKET / CURSED PICKS (strictly Ranked Solo/Duo + Flex!)
    const pocket = pRanked?.pocketPick || l.bestWinrateChamp;
    const cursed = pRanked?.cursedPick || l.cursedChamp;
    const pickScope = pRanked?.pocketPick ? "Ranked" : "2026";
    slides.push(`
      <section class="slide s-bone" data-title="Rift Roast">
        <div class="slide-inner">
          <div class="p-bar">
            <span>PLAYSTYLE &amp; RANKED PICKS // 2026</span>
            <span>${pRanked ? `${pRanked.totalRankedGames} RANKED GAMES` : `${l.uniqueChampions} CHAMPS`}</span>
          </div>
          <div>
            <h2 class="p-h2">${esc(ins.lolInsight.riftPersona)}</h2>
            <p class="p-lead" style="margin-top:8px;color:var(--muted);">${esc(ins.lolInsight.roast)}</p>
          </div>
          <div class="q-tabs" data-no-tap>
            <button class="q-tab active" type="button" data-qtab="all">All (${l.totalGames})</button>
            ${activeBuckets.map((qb: any) => `<button class="q-tab" type="button" data-qtab="${esc(qb.bucket)}">${esc(qb.short)} (${qb.games})</button>`).join("")}
          </div>
          <div class="q-pane" data-qpane="all">
            <div class="ledger">${renderChampRows(l.topChampions)}</div>
          </div>
          ${activeBuckets
            .map(
              (qb: any) => `
            <div class="q-pane" data-qpane="${esc(qb.bucket)}" hidden>
              <div class="ledger">${renderChampRows(qb.topChampions)}</div>
            </div>
          `,
            )
            .join("")}
          <div class="two-col">
            ${pocket ? `<div style="display:flex;align-items:center;gap:12px;border-left:3px solid var(--blonde);padding-left:14px;">${champImgTag(pocket.name, 44)}<div><div style="font-family:var(--font-mono);font-size:10px;color:var(--pine);text-transform:uppercase;font-weight:700;">${pickScope} Pocket Pick</div><div style="font-weight:700;font-size:1.05rem;">${esc(pocket.name)} · ${pocket.winRate}% WR (${pocket.games}g)</div></div></div>` : ""}
            ${cursed && cursed.name !== pocket?.name ? `<div style="display:flex;align-items:center;gap:12px;border-left:3px solid var(--crimson);padding-left:14px;">${champImgTag(cursed.name, 44)}<div><div style="font-family:var(--font-mono);font-size:10px;color:var(--crimson);text-transform:uppercase;font-weight:700;">${pickScope} Cursed Pick</div><div style="font-weight:700;font-size:1.05rem;">${esc(cursed.name)} · ${cursed.winRate}% WR (${cursed.games}g)</div></div></div>` : ""}
          </div>
          <div class="p-foot">
            <span>Signature Move: ${esc(ins.lolInsight.signatureMove)}</span>
          </div>
        </div>
      </section>
    `);

    // 8. TILT, "?" PINGS & THE INCIDENT — Single Bold Channel Tangerine Pop
    const inc = l.highlights.mostDeaths;
    const sameGame =
      l.highlights.mostKills.date === inc.date &&
      l.highlights.mostKills.champion === inc.champion &&
      l.highlights.mostKills.kills === inc.kills;
    const carry = sameGame
      ? (l.highlights.highestDamage.champion !== inc.champion || l.highlights.highestDamage.date !== inc.date
          ? l.highlights.highestDamage
          : l.highlights.longestGame)
      : l.highlights.mostKills;
    slides.push(`
      <section class="slide s-tangerine" data-slide-kind="ping" data-title="Pings &amp; Tilt">
        <div class="slide-inner">
          <div class="p-bar">
            <span>TILT TELEMETRY // ESPN NOT TOP 10</span>
            <span>#${l.pings.serverQuestionPingRank} IN GLITTER</span>
          </div>
          <div>
            <h2 class="p-giant">${fmtNum(l.pings.enemyMissing)} “?” PINGS.</h2>
            <p class="p-lead" style="margin-top:10px;">${l.pings.enemyMissingPerGame} enemy-missing pings per game · ${l.surrenderRate}% FF rate (${l.earlySurrenderCount} early FFs) · ${l.longestWinStreak}W streak vs ${l.longestLossStreak}L spiral.</p>
          </div>
          <div class="two-col">
            <div style="background:var(--obsidian);color:var(--bone);padding:20px;border:1px solid var(--ink);">
              <div style="font-family:var(--font-mono);font-size:10px;color:var(--tangerine);text-transform:uppercase;letter-spacing:0.08em;">Not Top 10 · The Incident · ${esc(inc.date)}</div>
              <div style="display:flex;align-items:center;gap:12px;margin:8px 0;">
                ${champImgTag(inc.champion, 40)}
                <div style="font-family:var(--font-display);font-size:1.55rem;line-height:1;">${inc.kills}/${inc.deaths}/${inc.assists} ${esc(inc.champion)}</div>
              </div>
              <p style="margin:0;font-size:0.9rem;line-height:1.48;opacity:0.86;">${esc(ins.lolInsight.theIncidentCaption)}</p>
            </div>
            <div style="background:var(--bone);color:var(--ink);padding:20px;border:1px solid var(--ink);">
              <div style="font-family:var(--font-mono);font-size:10px;color:var(--pine);text-transform:uppercase;letter-spacing:0.08em;font-weight:700;">${sameGame ? "Marathon / Heavyweight" : "Play of the Year"} · ${esc(carry.date)}</div>
              <div style="display:flex;align-items:center;gap:12px;margin:8px 0;">
                ${champImgTag(carry.champion, 40)}
                <div style="font-family:var(--font-display);font-size:1.55rem;line-height:1;">${carry.kills}/${carry.deaths}/${carry.assists} ${esc(carry.champion)}</div>
              </div>
              <p style="margin:0;font-size:0.9rem;line-height:1.48;color:var(--muted);">${esc(prettyQueue(carry.queue))} (${carry.win ? "Victory" : "Defeat"}) · ${fmtNum(carry.damage)} damage in ${carry.durationMin} min.</p>
            </div>
          </div>
          <div class="p-foot">
            <span>${l.lateNightGamesPct}% late-night games (11p–4a PT)</span>
            <span>${fmtNum(l.combat.controlWards)} control wards bought</span>
          </div>
        </div>
      </section>
    `);

    // 9. CRAZY GAMES — Calm Bone Grid
    if (myCrazy.length > 0) {
      slides.push(`
        <section class="slide s-bone" data-title="Crazy Games">
          <div class="slide-inner">
            <div class="p-bar">
              <span>HALL OF MADNESS // OUTLIER BOX SCORES</span>
              <span>2026 RECEIPTS</span>
            </div>
            <div>
              <h2 class="p-h2">Your Craziest Games of 2026.</h2>
            </div>
            <div class="crazy-grid">
              ${myCrazy
                .map(
                  (cg: any) => `
                <div class="crazy-tile ${cg.tone}">
                  <div class="ct-badge">${esc(cg.badge)}</div>
                  <div class="ct-head">${esc(cg.headline)}</div>
                  <div class="ct-det">${esc(cg.detail)}</div>
                  <div class="ct-meta">${esc(cg.meta)}</div>
                </div>
              `,
                )
                .join("")}
            </div>
            <div class="p-foot">
              <span>Scout for LoL Report Lake</span>
              <span>2026 Season</span>
            </div>
          </div>
        </section>
      `);
    }

    // 10. RANKED SQUAD SYNERGY — Deep PNW Pine (strictly Solo/Duo + Ranked Flex!)
    const rankedSquad = pRanked?.topSquadmates || [];
    if (rankedSquad.length > 0) {
      slides.push(`
        <section class="slide s-pine" data-title="Duos">
          <div class="slide-inner">
            <div class="p-bar" style="color:var(--bone);border-color:rgba(245,241,232,0.28);">
              <span>RANKED SQUAD SYNERGY // SOLO &amp; FLEX ONLY</span>
              <span>${pRanked.squadGamesPct}% OF RANKED WITH SQUAD</span>
            </div>
            <div>
              <h2 class="p-h2">Who carried your LP — and who tanked it.</h2>
            </div>
            <div class="ledger">
              ${rankedSquad
                .map(
                  (tm: any) => `
                <div class="ledger-row" style="border-color:rgba(245,241,232,0.22);">
                  <span>${tm.slug ? `<a href="./${esc(tm.slug)}.html" style="text-decoration:underline;text-underline-offset:3px;">${esc(tm.name)} →</a>` : esc(tm.name)}</span>
                  <span class="lr-meta">${tm.games} Ranked games together</span>
                  <span class="lr-wr" style="color:${tm.winRate >= 52 ? "#86efac" : tm.winRate <= 45 ? "#fda4af" : "var(--bone)"};">${tm.winRate}% WR</span>
                </div>
              `,
                )
                .join("")}
            </div>
            <div class="two-col">
              ${pRanked.bestSynergy ? `<div style="border-left:3px solid #86efac;padding-left:14px;"><div style="font-family:var(--font-mono);font-size:10px;color:#86efac;text-transform:uppercase;">Ranked Free LP Duo</div><div style="font-family:var(--font-display);font-size:1.55rem;margin-top:2px;">${esc(pRanked.bestSynergy.name)} · ${pRanked.bestSynergy.winRate}% WR</div><div style="font-size:0.86rem;opacity:0.75;">${pRanked.bestSynergy.games} Ranked games together</div></div>` : ""}
              ${pRanked.cursedDuo && pRanked.cursedDuo.name !== pRanked.bestSynergy?.name ? `<div style="border-left:3px solid #fda4af;padding-left:14px;"><div style="font-family:var(--font-mono);font-size:10px;color:#fda4af;text-transform:uppercase;">Ranked Cursed Duo</div><div style="font-family:var(--font-display);font-size:1.55rem;margin-top:2px;">${esc(pRanked.cursedDuo.name)} · ${pRanked.cursedDuo.winRate}% WR</div><div style="font-size:0.86rem;opacity:0.75;">${pRanked.cursedDuo.games} Ranked games — friendship tested</div></div>` : ""}
            </div>
            <div class="p-foot" style="color:var(--bone);border-color:rgba(245,241,232,0.28);">
              <span>Ranked Solo/Duo &amp; Flex only (ARAM/Arena excluded)</span>
              <span>Click any teammate to open their Wrapped</span>
            </div>
          </div>
        </section>
      `);
    }
  }

  // 10B. AI PROFILE GUESS — Blind Deduction Card
  const pf = profiles[p.slug];
  if (pf) {
    slides.push(`
      <section class="slide s-bone" data-title="AI Profile">
        <div class="slide-inner">
          <div class="p-bar">
            <span>AI PROFILE GUESS // BLIND DEDUCTION</span>
            <span>CONFIDENCE: ${pf.confidencePct}%</span>
          </div>
          <div>
            <h2 class="p-h2">Who the AI thinks ${esc(p.displayName)} is IRL.</h2>
          </div>
          <div class="profile-grid">
            <div class="pf-field"><span class="pf-lbl">Guessed Age</span><span class="pf-val">${esc(pf.guessedAge)}</span></div>
            <div class="pf-field"><span class="pf-lbl">Guessed Gender</span><span class="pf-val">${esc(pf.guessedGender)}</span></div>
            <div class="pf-field"><span class="pf-lbl">Guessed Location</span><span class="pf-val">${esc(pf.guessedLocation)}</span></div>
            <div class="pf-field"><span class="pf-lbl">Guessed Job</span><span class="pf-val">${esc(pf.guessedJob)}</span></div>
            <div class="pf-field"><span class="pf-lbl">Car / Commute</span><span class="pf-val">${esc(pf.guessedCar)}</span></div>
            <div class="pf-field"><span class="pf-lbl">Relationship Vibe</span><span class="pf-val">${esc(pf.guessedRelationship)}</span></div>
            <div class="pf-field"><span class="pf-lbl">2 AM Order</span><span class="pf-val">${esc(pf.guessed2amOrder)}</span></div>
          </div>
          <div class="deduction-note">
            <strong style="color:var(--ink);font-family:var(--font-mono);font-size:11px;text-transform:uppercase;display:block;margin-bottom:4px;">Forensic Deduction</strong>
            ${esc(pf.deductionNote)}
          </div>
          <div class="p-foot">
            <span>Blind AI Profiling Unit</span>
            <span>How close did we get?</span>
          </div>
        </div>
      </section>
    `);
  }

  // 10C. WHICH POKÉMON ARE YOU? — Pokédex Entry + Bespoke Risograph Pokémon Print
  const pk = pokemonMap[p.slug];
  if (pk) {
    slides.push(`
      <section class="slide s-bone" data-slide-kind="pokemon" data-title="Pokémon">
        <div class="slide-inner">
          <div class="p-bar">
            <span>WHO'S THAT GLAMER? // 2026 POKÉDEX</span>
            <span>NO. ${esc(pk.dexNumber)}</span>
          </div>
          <div class="art-split">
            <div>
              <div style="font-family:var(--font-mono);font-size:11px;color:var(--crimson);font-weight:700;text-transform:uppercase;letter-spacing:0.08em;">Your 2026 Spirit Pokémon</div>
              <h2 class="p-giant" style="margin-top:4px;">${esc(pk.pokemon)}</h2>
              <div class="poke-types">
                ${(pk.types || []).map((t: string) => `<span class="poke-type">${esc(t)}</span>`).join("")}
              </div>
              <div class="poke-meta-grid">
                <div class="pf-field"><span class="pf-lbl">Ability</span><span class="pf-val">${esc(pk.ability)}</span></div>
                <div class="pf-field"><span class="pf-lbl">Signature Move</span><span class="pf-val">${esc(pk.signatureMove)}</span></div>
              </div>
              <div class="deduction-note">
                <strong style="color:var(--ink);font-family:var(--font-mono);font-size:10.5px;text-transform:uppercase;display:block;margin-bottom:4px;">Pokédex Entry</strong>
                ${esc(pk.pokedexEntry)}
              </div>
            </div>
            <div class="art-frame cover-portrait" style="background:var(--bone-2);max-width:370px;justify-self:end;width:100%;">
              <img src="./assets/pokemon/${esc(p.slug)}.jpg" alt="${esc(pk.pokemon)} risograph illustration" style="aspect-ratio:1/1;object-fit:cover;" />
              <div class="hero-art-cap" style="padding:5px 2px 0;">
                <span>${esc(pk.dexNumber)} ${esc(pk.pokemon).toUpperCase()}</span>
                <span>${esc((pk.types || []).join(" / "))}</span>
              </div>
            </div>
          </div>
          <div class="p-foot">
            <span>Glitter Boys Regional Dex</span>
            <span>36 Unique Species · Zero Duplicates</span>
          </div>
        </div>
      </section>
    `);
  }

  // 11. FINALE — Madden Ultimate Team Card (w/ Real Champ Portrait) + Editorial Superlatives
  const wonYearbook = yearbookBySlug.get(p.slug) || [];
  slides.push(`
    <section class="slide s-bone" data-slide-kind="finale" data-title="2026 Card">
      <div class="slide-inner">
        <div class="p-bar">
          <span>2026 ULTIMATE TEAM CARD &amp; SUPERLATIVES</span>
          <span>THAT'S A WRAP</span>
        </div>
        <div class="mut-layout">
          <div class="mut-card"
            data-slug="${esc(p.slug)}"
            data-name="${esc(p.displayName)}"
            data-ovr="${ovr}"
            data-stand="${esc(ins.archetype)}"
            data-msgs="${d ? fmtNum(d.totalMessages) : "0"}"
            data-games="${l ? fmtNum(l.totalGames) : "0"}"
            data-slot3lbl="${l ? "TOP CHAMP" : "HOME CH"}"
            data-slot3val="${l ? esc(topChampName ?? "-") : `#${esc(d?.topChannels[0]?.name ?? "chat")}`}"
            data-slot4lbl="${l ? "? PINGS" : "STREAK"}"
            data-slot4val="${l ? fmtNum(l.pings.enemyMissing) : `${d?.longestStreakDays ?? 0}d`}"
            data-toast="${esc(ins.closingToast)}"
          >
            <div class="mut-top">
              <div>
                <div class="mut-ovr">${ovr}</div>
                <div style="font-family:var(--font-mono);font-size:10px;color:var(--blonde);text-transform:uppercase;">2026 Glamer OVR</div>
              </div>
              ${portraitImgTag(p.slug, p.displayName, 64, "portrait-ico") || (topChampName ? champImgTag(topChampName, 58) : `<div style="font-family:var(--font-mono);font-size:10.5px;color:var(--hextech);text-align:right;">GLITTER BOYS<br/>SEATTLE, WA</div>`)}
            </div>
            <div class="mut-name">${esc(p.displayName)}</div>
            <div style="margin-top:5px;font-family:var(--font-mono);font-size:11px;color:var(--hextech);">${esc(ins.archetype)}</div>
            <div class="mut-stats">
              <div class="mut-stat"><strong>${d ? fmtNum(d.totalMessages) : "0"}</strong>Messages</div>
              <div class="mut-stat"><strong>${l ? fmtNum(l.totalGames) : "0"}</strong>LoL Games</div>
              <div class="mut-stat"><strong>${l ? esc(topChampName ?? "-") : `#${esc(d?.topChannels[0]?.name ?? "chat")}`}</strong>${l ? "Top Champ" : "Home Ch"}</div>
              <div class="mut-stat"><strong>${l ? fmtNum(l.pings.enemyMissing) : `${d?.longestStreakDays ?? 0}d`}</strong>${l ? "“?” Pings" : "Streak"}</div>
            </div>
            <p style="margin:10px 0 0;font-size:0.88rem;line-height:1.48;color:rgba(245,241,232,0.86);border-top:1px solid rgba(255,255,255,0.16);padding-top:10px;">${esc(ins.closingToast)}</p>
          </div>
          <div class="award-stack">
            ${wonYearbook.map((aw: any) => `
              <div class="award-row" style="border-left-color:var(--tangerine);">
                <div style="font-family:var(--font-mono);font-size:10px;color:var(--tangerine);font-weight:700;text-transform:uppercase;">2026 Yearbook Winner</div>
                <div class="ar-title">${esc(aw.category)}</div>
                <p class="ar-body">${esc(aw.blurb)}</p>
              </div>
            `).join("")}
            ${(ins.superlatives || [])
              .map(
                (a: any) => `
              <div class="award-row">
                <div class="ar-title">${esc(a.title)}</div>
                <p class="ar-body">${esc(a.reason)}</p>
              </div>
            `,
              )
              .join("")}
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;">
              <button class="nav-btn primary" id="downloadCardBtn" type="button">↓ Save Card PNG</button>
              <a class="nav-btn" href="./${esc(nextPerson.slug)}.html" style="color:var(--ink);border-color:var(--ink);">Next: ${esc(nextPerson.displayName)} →</a>
              <a class="nav-btn" href="./compare.html#${esc(p.slug)}-vs-${esc(nextPerson.slug)}" style="color:var(--ink);border-color:var(--rule);">Compare</a>
              <a class="nav-btn" href="./yearbook.html" style="color:var(--ink);border-color:var(--rule);">Yearbook</a>
              <a class="nav-btn" href="./index.html" style="color:var(--ink);border-color:var(--rule);">All 36</a>
            </div>
          </div>
        </div>
        <div class="p-foot">
          <span>Glamer 2026 Wrapped</span>
          <span>See you in 2027</span>
        </div>
      </div>
    </section>
  `);

  const personHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${esc(p.displayName)} — Glamer 2026 Wrapped</title>
  ${FONTS_LINK}
  <link rel="stylesheet" href="./styles.css" />
</head>
<body class="deck-page s-bone-bg" data-bg-theme="s-bone">
  <div id="bgTex" data-light="./assets/bgs/${esc(p.slug)}-light.jpg" data-dark="./assets/bgs/${esc(p.slug)}-dark.jpg" aria-hidden="true"></div>
  <canvas id="bgCanvas" aria-hidden="true"></canvas>
  <div class="deck-shell">
    <header class="deck-topbar">
      <div class="progress-track" role="tablist" aria-label="Wrapped slides">
        ${slides
          .map((s, i) => {
            const m = s.match(/data-title="([^"]+)"/);
            const rawTitle = m ? m[1].replace(/&amp;/g, "&") : `Slide ${i + 1}`;
            return `<button class="progress-seg" type="button" data-label="${esc(`${i + 1}. ${rawTitle}`)}" aria-label="${i + 1}: ${esc(rawTitle)}"></button>`;
          })
          .join("")}
      </div>
      <div class="topbar-row">
        <div style="display:flex;gap:6px;align-items:center;">
          <a class="top-btn hide-mobile" href="./index.html">← All Glamers</a>
          <a class="top-btn show-mobile" href="./index.html" aria-label="All Glamers">← All</a>
          <a class="top-btn hide-mobile" href="./yearbook.html">Yearbook</a>
          <a class="top-btn hide-mobile" href="./compare.html#${esc(p.slug)}-vs-${esc(nextPerson.slug)}">Compare</a>
        </div>
        <span class="top-title">${esc(p.displayName)} · ${ovr}</span>
        <div style="display:flex;gap:5px;align-items:center;">
          <button class="top-btn" id="sfxToggle" type="button">SFX: Off</button>
          <button class="top-btn" id="fxToggle" type="button">FX: On</button>
          <button class="top-btn" id="modeToggle" type="button">Scroll</button>
        </div>
      </div>
    </header>
    <main class="slides-stage">
      ${slides.join("\n")}
    </main>
    <nav class="deck-nav" aria-label="Slide navigation">
      <div class="deck-nav-inner">
        <button class="nav-btn" id="prevBtn" type="button">← Prev</button>
        <span class="nav-counter" id="slideCounter">1 / ${slides.length}</span>
        <button class="nav-btn primary" id="nextBtn" type="button">Next →</button>
      </div>
    </nav>
  </div>
  <script src="./bg-fx.js"></script>
  <script src="./sfx.js"></script>
  <script src="./deck.js"></script>
</body>
</html>
`;
  fs.writeFileSync(path.join(SITE_DIR, `${p.slug}.html`), personHtml);
}

// Build Index Page (3/5 Editorial Zine Cover + Framed Risograph Print + Calm Roster + Hall of Madness)
const g = stats.global;
const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Glamer 2026 Wrapped</title>
  ${FONTS_LINK}
  <link rel="stylesheet" href="./styles.css" />
</head>
<body class="s-bone-bg" data-bg-theme="s-bone">
  <canvas id="bgCanvas" aria-hidden="true"></canvas>
  <div class="index-wrap">
    <div class="zine-topbar" style="justify-content:flex-end;">
      <button id="fxToggle" type="button" style="appearance:none;background:none;border:1px solid var(--rule);padding:2px 8px;font:inherit;color:inherit;cursor:pointer;">FX: On</button>
    </div>

    <header class="hero-split">
      <div>
        <h1 class="hero-title">Glamer 2026<br/>Wrapped</h1>
        <p class="hero-sub">
          12,510 Discord messages, 10,459 League of Legends matches, 1,343 hours staring at a gray screen, and 77,139 enemy-missing pings — distilled into 36 personalized decks.
        </p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:20px;">
          <a class="nav-btn primary" href="./yearbook.html">★ 2026 Yearbook (${(yearbook.awards || []).length}) →</a>
          <a class="nav-btn" href="./compare.html" style="color:var(--ink);border-color:var(--ink);">⚔️ Compare Two Glamers →</a>
        </div>
      </div>
      <div class="hero-art">
        <img src="./assets/hero-zine.jpg" alt="Seattle Space Needle and Mt. Rainier risograph poster" />
      </div>
    </header>

    <section class="ledger-strip" aria-label="2026 server totals">
      <div class="ledger-cell"><div class="lc-num">${fmtNum(g.discord.totalMessages)}</div><div class="lc-lbl">Discord Msgs</div></div>
      <div class="ledger-cell"><div class="lc-num">${fmtNum(g.lol.uniqueMatches)}</div><div class="lc-lbl">LoL Matches</div></div>
      <div class="ledger-cell"><div class="lc-num">${fmtNum(g.lol.totalHours)}h</div><div class="lc-lbl">Hours Played</div></div>
      <div class="ledger-cell"><div class="lc-num">${fmtNum(g.lol.totalGrayScreenHours)}h</div><div class="lc-lbl">Gray Screen</div></div>
      <div class="ledger-cell"><div class="lc-num">${fmtNum(g.lol.totalQuestionPings)}</div><div class="lc-lbl">“?” Pings</div></div>
      <div class="ledger-cell"><div class="lc-num">${fmtNum(g.lol.totalPentas)}</div><div class="lc-lbl">Pentakills</div></div>
    </section>

    <div class="toolbar">
      <div class="filter-pills" role="group" aria-label="Filter Glamers">
        <button class="pill-btn active" type="button" data-filter="all">All (${g.totalPeople})</button>
        <button class="pill-btn" type="button" data-filter="both">Discord + LoL (${g.bothCount})</button>
        <button class="pill-btn" type="button" data-filter="lol">LoL Grinders (${g.lolOnlyCount})</button>
        <button class="pill-btn" type="button" data-filter="discord">Chat Royalty (${g.discordOnlyCount})</button>
      </div>
      <input class="search-input" id="rosterSearch" type="search" placeholder="Search name, champ..." aria-label="Search Glamers" />
    </div>

    <main class="roster-grid">
      ${stats.people
        .map((p: any, idx: number) => {
          const ins = insights[p.slug];
          const d = p.discord;
          const l = p.lol;
          const { ovr } = computeStandAndOvr(p);
          const topChamp = l?.topChampions?.[0]?.name;
          const accent = CARD_ACCENTS[idx % CARD_ACCENTS.length];
          const searchBlob = [p.displayName, p.discordUsername ?? "", ...(p.aliases || []), ins.archetype, topChamp ?? ""]
            .join(" ")
            .toLowerCase();
          return `
            <a class="glamer-card" href="./${esc(p.slug)}.html" data-tier="${esc(p.dataTier)}" data-search="${esc(searchBlob)}" style="--card-accent:${accent};">
              <div>
                <div class="gc-top">
                  <div class="gc-id">
                    ${portraitImgTag(p.slug, p.displayName, 50) || champImgTag(topChamp, 40)}
                    <div>
                      <div class="gc-name">${esc(p.displayName)}</div>
                      <div class="gc-handle">${p.discordUsername ? `@${esc(p.discordUsername)}` : "Scout for LoL"}</div>
                    </div>
                  </div>
                  <span class="gc-ovr">${ovr} OVR</span>
                </div>
                <div style="margin-top:12px;">
                  <div class="gc-arch">${esc(ins.archetype)}</div>
                  <p class="gc-tag">${esc(ins.archetypeTagline)}</p>
                </div>
              </div>
              <div class="gc-foot">
                <span>${d ? `${fmtNum(d.totalMessages)} msgs` : "0 msgs"} · ${l ? `${fmtNum(l.totalGames)}g` : "chat"}</span>
                <span class="gc-cta">Open →</span>
              </div>
            </a>
          `;
        })
        .join("\n")}
    </main>

    <section class="idx-section" aria-label="2026 Crazy Games Hall of Madness">
      <div class="idx-sec-head">
        <h2 class="idx-sec-title">2026 Hall of Madness</h2>
        <span class="idx-sec-sub">Separated by Queue · Solo/Duo, Flex, ARAM &amp; Arena</span>
      </div>
      <div class="filter-pills" style="margin-bottom:16px;" role="group" aria-label="Filter Hall of Madness by queue">
        <button class="pill-btn active" type="button" data-mad-q="solo">Solo/Duo &amp; Ranked (${fmtNum(queueStats.globalByBucket.solo?.uniqueMatches)})</button>
        <button class="pill-btn" type="button" data-mad-q="flex">Ranked Flex (${fmtNum(queueStats.globalByBucket.flex?.uniqueMatches)})</button>
        <button class="pill-btn" type="button" data-mad-q="aram">ARAM / Mayhem (${fmtNum(queueStats.globalByBucket.aram?.uniqueMatches)})</button>
        <button class="pill-btn" type="button" data-mad-q="arena">Arena (${fmtNum(queueStats.globalByBucket.arena?.uniqueMatches)})</button>
      </div>
      <div class="madness-grid">
        ${(["solo", "flex", "aram", "arena"] as const)
          .flatMap((bk) =>
            (queueStats.serverMadnessByBucket[bk] || []).map(
              (r: any) => `
          <a class="mad-card ${r.tone}" data-mad-bucket="${bk}" href="${r.slug ? `./${esc(r.slug)}.html` : "#"}" ${bk === "solo" ? "" : "hidden"}>
            <div class="mad-lbl">${esc(r.label)}</div>
            <div class="mad-who">${esc(r.player)}</div>
            <div class="mad-stat">${esc(r.stat)}</div>
            <div class="mad-meta">${esc(r.meta)}</div>
          </a>
        `,
            ),
          )
          .join("")}
      </div>
    </section>
  </div>
  <script src="./bg-fx.js"></script>
  <script src="./index.js"></script>
</body>
</html>
`;

fs.writeFileSync(path.join(SITE_DIR, "index.html"), indexHtml);

// Build dedicated 2026 Glamer Yearbook Awards page (yearbook.html)
const personBySlug = new Map<string, any>(stats.people.map((p: any) => [p.slug, p]));
const yearbookHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>2026 Glamer Yearbook Awards</title>
  ${FONTS_LINK}
  <link rel="stylesheet" href="./styles.css" />
</head>
<body class="s-bone-bg" data-bg-theme="s-bone">
  <canvas id="bgCanvas" aria-hidden="true"></canvas>
  <div class="index-wrap">
    <div class="zine-topbar">
      <span><a href="./index.html" style="font-weight:700;color:var(--ink);">← Back to All 36 Glamers</a></span>
      <button id="fxToggle" type="button" style="appearance:none;background:none;border:1px solid var(--rule);padding:2px 8px;font:inherit;color:inherit;cursor:pointer;">FX: On</button>
    </div>

    <header class="hero-split" style="padding:32px 0 28px;">
      <div>
        <h1 class="hero-title">Glamer 2026<br/>Yearbook Awards</h1>
        <div style="margin-top:16px;"><a class="nav-btn" href="./compare.html" style="color:var(--ink);border-color:var(--ink);">⚔️ Compare Two Glamers →</a></div>
      </div>
      <div class="hero-art">
        <img src="./assets/yearbook-banner.jpg" alt="2026 Yearbook Awards risograph illustration" />
      </div>
    </header>

    <div class="toolbar">
      <div class="filter-pills" role="group" aria-label="Filter Yearbook Awards">
        <button class="pill-btn active" type="button" data-yb="all">All (${(yearbook.awards || []).length})</button>
        <button class="pill-btn" type="button" data-yb="CHAT & LORE">Chat &amp; Lore</button>
        <button class="pill-btn" type="button" data-yb="RIFT & GAMING">Rift &amp; Gaming</button>
        <button class="pill-btn" type="button" data-yb="CHAOS & VIBES">Chaos &amp; Vibes</button>
      </div>
    </div>

    <main class="yb-grid">
      ${(yearbook.awards || [])
        .map((aw: any) => {
          const wp = personBySlug.get(aw.winnerSlug);
          const topChamp = wp?.lol?.topChampions?.[0]?.name;
          return `
            <article class="yb-card" data-sec="${esc(aw.section)}">
              <div>
                <div class="yb-top">
                  <span class="yb-sec">${esc(aw.section)}</span>
                </div>
                <h2 class="yb-cat">${esc(aw.category)}</h2>
              </div>
              <a class="yb-winner" href="./${esc(aw.winnerSlug)}.html">
                ${portraitImgTag(aw.winnerSlug, aw.winnerName, 48) || champImgTag(topChamp, 40)}
                <div>
                  <div style="font-family:var(--font-mono);font-size:10px;color:var(--muted);text-transform:uppercase;">Winner</div>
                  <div class="yb-wname">${esc(aw.winnerName)} →</div>
                </div>
              </a>
              <p class="yb-blurb">${esc(aw.blurb)}</p>
              <div class="yb-ru">
                <span>Runner-up: <a href="./${esc(aw.runnerUpSlug)}.html">${esc(aw.runnerUpName)}</a></span>
              </div>
            </article>
          `;
        })
        .join("\n")}
    </main>
  </div>
  <script src="./bg-fx.js"></script>
  <script>
    (function () {
      const cards = Array.from(document.querySelectorAll(".yb-card"));
      const btns = Array.from(document.querySelectorAll("[data-yb]"));
      btns.forEach((b) => b.addEventListener("click", () => {
        const f = b.getAttribute("data-yb");
        btns.forEach((x) => x.classList.toggle("active", x === b));
        cards.forEach((c) => { c.hidden = f !== "all" && c.getAttribute("data-sec") !== f; });
      }));
    })();
  </script>
</body>
</html>
`;
fs.writeFileSync(path.join(SITE_DIR, "yearbook.html"), yearbookHtml);

// Build Head-to-Head Compare Page (compare.html)
const compareRoster = stats.people.map((p: any) => {
  const { ovr, axes } = computeStandAndOvr(p);
  const pk = pokemonMap[p.slug];
  return {
    slug: p.slug,
    name: p.displayName,
    ovr,
    stand: insights[p.slug]?.archetype ?? "",
    pokemon: pk ? `${pk.pokemon} (${pk.dexNumber})` : "-",
    msgs: p.discord?.totalMessages ?? 0,
    games: p.lol?.totalGames ?? 0,
    wr: p.lol?.winRate ?? 0,
    gray: p.lol?.totalGrayScreenHours ?? 0,
    pings: p.lol?.pings?.enemyMissing ?? 0,
    pentas: p.lol?.combat?.pentaKills ?? 0,
    topChamp: p.lol?.topChampions?.[0]?.name ?? "None",
    axes: axes.map((a) => a.val),
  };
});

const compareHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Head-to-Head Compare — Glamer 2026 Wrapped</title>
  ${FONTS_LINK}
  <link rel="stylesheet" href="./styles.css" />
</head>
<body class="s-bone-bg" data-bg-theme="s-bone">
  <canvas id="bgCanvas" aria-hidden="true"></canvas>
  <div class="index-wrap">
    <div class="zine-topbar">
      <span><a href="./index.html" style="font-weight:700;color:var(--ink);">← Back to All 36 Glamers</a></span>
      <span>Head-to-Head Matchup · 2026</span>
      <span style="display:flex;align-items:center;gap:12px;"><a href="./yearbook.html" style="font-weight:600;color:var(--ink);">Yearbook</a><button id="fxToggle" type="button" style="appearance:none;background:none;border:1px solid var(--rule);padding:2px 8px;font:inherit;color:inherit;cursor:pointer;">FX: On</button></span>
    </div>

    <header class="hero-split" style="padding:28px 0 24px;">
      <div>
        <h1 class="hero-title">Glamer<br/>Compare</h1>
      </div>
      <div class="hero-art">
        <img src="./assets/compare-banner.jpg" alt="Head to head risograph versus illustration" />
      </div>
    </header>

    <section class="cmp-pickers" aria-label="Choose two Glamers">
      <select class="cmp-select" id="pickA" aria-label="Glamer A"></select>
      <div class="cmp-vs">VS</div>
      <select class="cmp-select" id="pickB" aria-label="Glamer B"></select>
    </section>

    <section class="cmp-cards" id="cmpCards"></section>

    <section class="cmp-body">
      <div class="chart-box" style="background:#fbf9f4;border-color:var(--rule);">
        <div class="chart-hdr"><span>Stat Radar Overlay</span><span id="radarLegend"></span></div>
        <div id="cmpRadar"></div>
      </div>
      <div>
        <div id="cmpBars"></div>
        <div class="chem-box" id="cmpChem"></div>
      </div>
    </section>
  </div>
  <script src="./bg-fx.js"></script>
  <script>
    (function () {
      const ROSTER = ${JSON.stringify(compareRoster)};
      const DUOS = ${JSON.stringify(duoMatrix)};
      const bySlug = new Map(ROSTER.map(r => [r.slug, r]));
      const pickA = document.getElementById("pickA");
      const pickB = document.getElementById("pickB");
      const cardsEl = document.getElementById("cmpCards");
      const radarEl = document.getElementById("cmpRadar");
      const legendEl = document.getElementById("radarLegend");
      const barsEl = document.getElementById("cmpBars");
      const chemEl = document.getElementById("cmpChem");

      ROSTER.forEach(r => {
        const oa = document.createElement("option"); oa.value = r.slug; oa.textContent = r.name + " (" + r.ovr + " OVR)"; pickA.appendChild(oa);
        const ob = document.createElement("option"); ob.value = r.slug; ob.textContent = r.name + " (" + r.ovr + " OVR)"; pickB.appendChild(ob);
      });

      function dualRadar(a, b) {
        const labels = ["CHAT", "GRIND", "CARRY", "PING", "DEAD", "TILT"];
        const cx = 140, cy = 126, rMax = 76;
        const pt = (i, frac) => {
          const ang = -Math.PI / 2 + (i * Math.PI * 2) / 6;
          return [cx + Math.cos(ang) * rMax * frac, cy + Math.sin(ang) * rMax * frac];
        };
        const ring = (f) => labels.map((_, i) => pt(i, f).map(n => n.toFixed(1)).join(",")).join(" ");
        const poly = (arr) => arr.map((v, i) => pt(i, Math.max(0.14, v / 100)).map(n => n.toFixed(1)).join(",")).join(" ");
        return '<svg viewBox="0 0 280 256" style="width:100%;max-width:270px;height:auto;display:block;margin:0 auto">'
          + '<polygon points="' + ring(1) + '" fill="none" stroke="rgba(21,20,18,0.28)" stroke-width="1.5"/>'
          + '<polygon points="' + ring(0.66) + '" fill="none" stroke="rgba(21,20,18,0.14)"/>'
          + '<polygon points="' + ring(0.33) + '" fill="none" stroke="rgba(21,20,18,0.1)"/>'
          + '<polygon points="' + poly(a.axes) + '" fill="rgba(240,116,39,0.28)" stroke="#f07427" stroke-width="2.2"/>'
          + '<polygon points="' + poly(b.axes) + '" fill="rgba(26,22,61,0.26)" stroke="#1a163d" stroke-width="2.2"/>'
          + labels.map((lbl, i) => {
              const [x, y] = pt(i, 1.28);
              return '<text x="' + x.toFixed(1) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="middle" fill="#151412" font-family="IBM Plex Mono,monospace" font-size="10" font-weight="700">' + lbl + '</text>';
            }).join("")
          + '</svg>';
      }

      function render() {
        const a = bySlug.get(pickA.value) || ROSTER[0];
        const b = bySlug.get(pickB.value) || ROSTER[1];
        cardsEl.innerHTML = [a, b].map((x, idx) =>
          '<a class="cmp-card ' + (idx === 1 ? "b" : "") + '" href="./' + x.slug + '.html">'
          + '<img class="portrait-ico" src="./assets/portraits/' + x.slug + '.jpg" alt="' + x.name + '" width="68" height="68" />'
          + '<div style="flex:1;min-width:0;">'
          + '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;"><strong style="font-family:var(--font-display);font-size:1.65rem;text-transform:uppercase;line-height:1;">' + x.name + '</strong><span class="gc-ovr">' + x.ovr + ' OVR</span></div>'
          + '<div style="font-family:var(--font-mono);font-size:10.5px;color:var(--crimson);font-weight:700;margin-top:3px;">' + x.stand + '</div>'
          + '<div style="font-family:var(--font-mono);font-size:10.5px;color:var(--muted);margin-top:4px;">Pokémon: ' + x.pokemon + ' · Top: ' + x.topChamp + '</div>'
          + '</div></a>'
        ).join("");

        legendEl.innerHTML = '<span style="color:#f07427;font-weight:700;">■ ' + a.name + '</span> &nbsp; <span style="color:#1a163d;font-weight:700;">■ ' + b.name + '</span>';
        radarEl.innerHTML = dualRadar(a, b);

        const metrics = [
          ["Discord Messages", a.msgs, b.msgs, v => v.toLocaleString()],
          ["LoL Games Played", a.games, b.games, v => v.toLocaleString()],
          ["2026 Win Rate", a.wr, b.wr, v => v + "%"],
          ["Gray Screen Hours", a.gray, b.gray, v => v + "h"],
          ["“?” Pings Thrown", a.pings, b.pings, v => v.toLocaleString()],
          ["Pentakills", a.pentas, b.pentas, v => String(v)],
        ];
        barsEl.innerHTML = metrics.map(([lbl, va, vb, fmt]) => {
          const sum = (va + vb) || 1;
          const pa = Math.round((va / sum) * 100);
          return '<div class="tug-row">'
            + '<div class="tug-hdr"><span style="color:#c85a17;">' + fmt(va) + '</span><span>' + lbl + '</span><span style="color:#1a163d;">' + fmt(vb) + '</span></div>'
            + '<div class="tug-track"><div class="tug-a" style="width:' + pa + '%"></div><div class="tug-b" style="width:' + (100 - pa) + '%"></div></div>'
            + '</div>';
        }).join("");

        const key = a.slug < b.slug ? a.slug + "::" + b.slug : b.slug + "::" + a.slug;
        const pair = DUOS[key] || { games: 0, wins: 0, replies: 0 };
        const wr = pair.games > 0 ? Math.round((pair.wins / pair.games) * 100) + "%" : "—";
        chemEl.innerHTML =
          '<div class="chem-cell"><strong>' + pair.games + '</strong><span>Games Together</span></div>'
          + '<div class="chem-cell"><strong>' + wr + '</strong><span>2026 Duo Win Rate</span></div>'
          + '<div class="chem-cell"><strong>' + pair.replies + '</strong><span>Discord Replies</span></div>';
      }

      // Initialize from hash (#a-vs-b) or default Jerred vs Long
      const hash = (location.hash || "").replace(/^#/, "");
      const parts = hash.split("-vs-");
      pickA.value = (parts[0] && bySlug.has(parts[0])) ? parts[0] : "jerred";
      pickB.value = (parts[1] && bySlug.has(parts[1])) ? parts[1] : "long";
      pickA.addEventListener("change", render);
      pickB.addEventListener("change", render);
      render();
    })();
  </script>
</body>
</html>
`;
fs.writeFileSync(path.join(SITE_DIR, "compare.html"), compareHtml);
console.log(`Built 3/5 Editorial Zine v13 (${stats.people.length + 3} HTML pages + Yearbook + Compare + Pokémon + Mobile Polish)`);
