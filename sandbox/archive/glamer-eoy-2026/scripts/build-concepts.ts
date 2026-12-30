import fs from "node:fs";
import path from "node:path";

const BASE = path.resolve(import.meta.dir, "..");
const DATA_DIR = path.join(BASE, "data");
const OUT_DIR = path.join(BASE, "concepts");
fs.mkdirSync(OUT_DIR, { recursive: true });

const stats = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "computed-stats.json"), "utf8"));
const crazy = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "crazy-games.json"), "utf8"));
const insights: Record<string, any> = {};
for (let i = 0; i < 6; i++) {
  Object.assign(insights, JSON.parse(fs.readFileSync(path.join(DATA_DIR, "insights-v2", `batch-${i}.json`), "utf8")));
}

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const fmt = (n: number | null | undefined) => (n == null ? "0" : Math.round(n).toLocaleString("en-US"));

const roster = stats.people.map((p: any) => ({
  ...p,
  ins: insights[p.slug],
  crazy: crazy.perPerson[p.slug] || [],
}));

const sampleSlugs = ["jerred", "danny", "long"];
const samples = sampleSlugs.map((s) => roster.find((p: any) => p.slug === s)!);
const g = stats.global;

// Helper: clean monochrome / 2-color SVG bar chart
function barSvg(counts: number[], barFill: string, peakFill: string, textFill: string): string {
  const max = Math.max(1, ...counts);
  const labels = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
  return `<svg viewBox="0 0 360 96" style="width:100%;height:auto;display:block" role="img" aria-label="Monthly activity">
    ${counts
      .map((v, i) => {
        const h = Math.max(2, Math.round((v / max) * 68));
        const x = 8 + i * 29;
        const y = 74 - h;
        const fill = v === max && v > 0 ? peakFill : barFill;
        return `<rect x="${x}" y="${y}" width="21" height="${h}" fill="${fill}"/><text x="${x + 10.5}" y="90" text-anchor="middle" fill="${textFill}" font-size="9" font-family="monospace">${labels[i]}</text>`;
      })
      .join("")}
  </svg>`;
}

// ============================================================================
// CONCEPT A: BROADSHEET / PRINT MAGAZINE ANNUAL (Editorial Light, Hairline Grid)
// ============================================================================
function buildConceptA(): string {
  const p = samples[0]!; // Jerred default in dossier view
  const renderPersonDossier = (person: any) => {
    const d = person.discord;
    const l = person.lol;
    const ins = person.ins;
    return `
      <article class="dossier-view" data-view="${esc(person.slug)}" hidden>
        <div class="edition-bar">
          <button class="text-btn" data-go="index">← Front Page Directory</button>
          <span>PROFILE NO. ${String(roster.findIndex((x: any) => x.slug === person.slug) + 1).padStart(2, "0")} / 36</span>
          <span>GLITTER BOYS ANNUAL • 2026</span>
        </div>

        <header class="feature-head">
          <div class="kicker">${esc(ins.archetype)}</div>
          <h1 class="feature-title">${esc(person.displayName)}</h1>
          <p class="feature-dek">${esc(ins.archetypeTagline)}</p>
          <p class="feature-subdek">${esc(ins.yearInOneSentence)}</p>
        </header>

        <section class="ledger-strip">
          <div class="ledger-cell"><div class="l-num">${fmt(d?.totalMessages)}</div><div class="l-lbl">Discord Messages (#${d?.serverRank ?? "-"})</div></div>
          <div class="ledger-cell"><div class="l-num">${fmt(l?.totalGames)}</div><div class="l-lbl">LoL Games (${l?.totalHoursPlayed ?? 0} hrs)</div></div>
          <div class="ledger-cell"><div class="l-num">${l?.winRate ?? 0}%</div><div class="l-lbl">Win Rate (${l?.wins ?? 0}W–${l?.losses ?? 0}L)</div></div>
          <div class="ledger-cell"><div class="l-num">${l?.totalGrayScreenHours ?? 0}h</div><div class="l-lbl">Gray Screen (#${l?.serverGrayScreenRank ?? "-"})</div></div>
          <div class="ledger-cell"><div class="l-num">${fmt(l?.pings?.enemyMissing)}</div><div class="l-lbl">“?” Pings (#${l?.pings?.serverQuestionPingRank ?? "-"})</div></div>
        </section>

        <div class="broadsheet-cols">
          <div class="col-main">
            <h2 class="sec-head">I. The Case File</h2>
            <p class="body-copy">${esc(ins.discordInsight?.vibeSummary ?? "")}</p>
            <div class="exhibits">
              ${(ins.discordInsight?.chatExpose || [])
                .map(
                  (ex: any, i: number) => `
                <div class="exhibit-item">
                  <div class="ex-num">EXHIBIT 0${i + 1}</div>
                  <h3>${esc(ex.headline)}</h3>
                  <p>${esc(ex.body)}</p>
                </div>
              `,
                )
                .join("")}
            </div>

            <h2 class="sec-head" style="margin-top:36px;">II. On the Record (Verbatim 2026 Quotes)</h2>
            <div class="quotes-editorial">
              ${(ins.discordInsight?.iconicQuotes || [])
                .map(
                  (q: any) => `
                <figure class="ed-quote">
                  <blockquote>“${esc(q.text)}”</blockquote>
                  <figcaption>
                    <span class="q-src">#${esc(q.channel)} · ${esc(q.date)}</span>
                    <span class="q-note">${esc(q.caption)}</span>
                  </figcaption>
                </figure>
              `,
                )
                .join("")}
            </div>
          </div>

          <aside class="col-rail">
            <div class="rail-block">
              <div class="rail-kicker">RIFT EVALUATION</div>
              <h3 class="rail-title">${esc(ins.lolInsight?.riftPersona ?? "")}</h3>
              <p class="rail-copy">${esc(ins.lolInsight?.roast ?? "")}</p>
              <div class="sig-move"><strong>Signature Move:</strong> ${esc(ins.lolInsight?.signatureMove ?? "")}</div>
            </div>

            <div class="rail-block">
              <div class="rail-kicker">TOP CHAMPIONS</div>
              <table class="data-table">
                <thead><tr><th>Champion</th><th>Games</th><th>KDA</th><th>WR</th></tr></thead>
                <tbody>
                  ${(l?.topChampions || [])
                    .map(
                      (c: any) => `
                    <tr><td><strong>${esc(c.name)}</strong></td><td>${c.games}</td><td>${c.kda}</td><td class="${c.winRate >= 52 ? "pos" : c.winRate <= 45 ? "neg" : ""}">${c.winRate}%</td></tr>
                  `,
                    )
                    .join("")}
                </tbody>
              </table>
            </div>

            <div class="rail-block">
              <div class="rail-kicker">MONTHLY DISCORD CADENCE</div>
              ${d ? barSvg(d.monthlyCounts, "#c7bfb0", "#b8291e", "#5a5347") : ""}
            </div>

            <div class="rail-block">
              <div class="rail-kicker">CRAZIEST GAMES OF 2026</div>
              ${(person.crazy || [])
                .slice(0, 4)
                .map(
                  (cg: any) => `
                <div class="crazy-line">
                  <div class="cl-tag">${esc(cg.badge)}</div>
                  <div class="cl-head">${esc(cg.headline)}</div>
                  <div class="cl-det">${esc(cg.detail)} · <span>${esc(cg.meta)}</span></div>
                </div>
              `,
                )
                .join("")}
            </div>

            <div class="rail-block">
              <div class="rail-kicker">2026 SUPERLATIVES</div>
              ${(ins.superlatives || [])
                .map(
                  (a: any) => `
                <div class="award-line"><strong>${esc(a.title)}:</strong> ${esc(a.reason)}</div>
              `,
                )
                .join("")}
            </div>
          </aside>
        </div>
      </article>
    `;
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Concept A — Broadsheet Annual | Glamer 2026</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;600&family=Instrument+Serif:ital@0;1&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,600;1,6..72,400&display=swap" />
<style>
  :root { --paper: #f6f2e9; --paper-2: #ede7da; --ink: #171513; --muted: #5e574c; --rule: #171513; --rule-soft: rgba(23,21,19,0.22); --red: #b8291e; --green: #1d6b41; }
  * { box-sizing: border-box; }
  body { margin:0; background: var(--paper); color: var(--ink); font-family: "Newsreader", Georgia, serif; line-height: 1.5; }
  .wrap { max-width: 1260px; margin: 0 auto; padding: 24px 32px 80px; }
  .demo-bar { display:flex; align-items:center; justify-content:space-between; gap:12px; border-bottom: 2px solid var(--rule); padding-bottom: 10px; margin-bottom: 18px; font-family: "IBM Plex Mono", monospace; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; }
  .demo-tabs { display:flex; gap:6px; flex-wrap:wrap; }
  .demo-tabs button, .text-btn { appearance:none; background:none; border:1px solid var(--rule); padding: 4px 10px; font-family: "IBM Plex Mono", monospace; font-size: 11px; text-transform:uppercase; cursor:pointer; color: var(--ink); }
  .demo-tabs button.active, .demo-tabs button:hover, .text-btn:hover { background: var(--ink); color: var(--paper); }

  .masthead { text-align:center; border-bottom: 4px double var(--rule); padding: 14px 0 22px; }
  .mast-meta { display:flex; justify-content:space-between; font-family:"IBM Plex Mono",monospace; font-size:11px; color: var(--muted); text-transform:uppercase; border-bottom:1px solid var(--rule-soft); padding-bottom:8px; margin-bottom:14px; }
  .masthead h1 { margin:0; font-family:"Instrument Serif", Georgia, serif; font-weight:400; font-size: clamp(3.4rem, 7vw, 6.2rem); line-height:0.92; letter-spacing:-0.02em; }
  .mast-sub { margin:10px auto 0; max-width: 680px; font-size: 1.15rem; font-style: italic; color: var(--muted); }

  .ledger-strip { display:grid; grid-template-columns: repeat(5, 1fr); border-bottom: 2px solid var(--rule); }
  .ledger-cell { padding: 16px 14px; border-right: 1px solid var(--rule-soft); }
  .ledger-cell:last-child { border-right: none; }
  .l-num { font-family:"Instrument Serif", Georgia, serif; font-size: 2.3rem; line-height:1; }
  .l-lbl { margin-top:4px; font-family:"IBM Plex Mono",monospace; font-size:10.5px; text-transform:uppercase; letter-spacing:0.05em; color: var(--muted); }

  .front-grid { display:grid; grid-template-columns: 2.1fr 1fr; gap: 32px; margin-top: 28px; }
  .sec-head { font-family:"IBM Plex Mono",monospace; font-size:12px; text-transform:uppercase; letter-spacing:0.1em; border-bottom: 2px solid var(--rule); padding-bottom: 6px; margin: 0 0 14px; }
  .dir-table { width:100%; border-collapse: collapse; font-size: 0.96rem; }
  .dir-table th { text-align:left; font-family:"IBM Plex Mono",monospace; font-size:10.5px; text-transform:uppercase; color:var(--muted); border-bottom:1px solid var(--rule); padding: 8px 6px; }
  .dir-table td { padding: 11px 6px; border-bottom: 1px solid var(--rule-soft); vertical-align: top; }
  .dir-table tr.clickable { cursor:pointer; }
  .dir-table tr.clickable:hover { background: var(--paper-2); }
  .dir-name { font-family:"Instrument Serif", Georgia, serif; font-size:1.35rem; line-height:1.1; }
  .dir-arch { font-style:italic; color: var(--red); font-size:0.9rem; }
  .mono { font-family:"IBM Plex Mono",monospace; font-size:0.82rem; }

  .blotter-item { padding: 12px 0; border-bottom: 1px solid var(--rule-soft); }
  .blotter-tag { font-family:"IBM Plex Mono",monospace; font-size:10px; text-transform:uppercase; color: var(--red); letter-spacing:0.08em; }
  .blotter-who { font-family:"Instrument Serif", Georgia, serif; font-size: 1.35rem; margin-top:2px; }
  .blotter-stat { font-size:0.92rem; }
  .blotter-meta { font-family:"IBM Plex Mono",monospace; font-size:10.5px; color:var(--muted); margin-top:2px; }

  /* Dossier view */
  .edition-bar { display:flex; justify-content:space-between; align-items:center; font-family:"IBM Plex Mono",monospace; font-size:11px; color:var(--muted); padding-bottom:12px; border-bottom:1px solid var(--rule-soft); }
  .feature-head { padding: 28px 0 24px; border-bottom: 2px solid var(--rule); }
  .kicker { font-family:"IBM Plex Mono",monospace; font-size:12px; text-transform:uppercase; letter-spacing:0.12em; color: var(--red); font-weight:600; }
  .feature-title { margin: 6px 0 10px; font-family:"Instrument Serif", Georgia, serif; font-weight:400; font-size: clamp(3.2rem, 6vw, 5.2rem); line-height:0.94; }
  .feature-dek { margin:0; font-size:1.45rem; font-style:italic; max-width: 820px; }
  .feature-subdek { margin:10px 0 0; font-size:1.05rem; color: var(--muted); max-width: 780px; }

  .broadsheet-cols { display:grid; grid-template-columns: 1.45fr 1fr; gap: 36px; margin-top: 28px; }
  .body-copy { font-size: 1.08rem; margin: 0 0 22px; }
  .exhibit-item { padding: 14px 0; border-top: 1px solid var(--rule-soft); }
  .ex-num { font-family:"IBM Plex Mono",monospace; font-size:10.5px; color:var(--red); letter-spacing:0.1em; }
  .exhibit-item h3 { margin: 3px 0 6px; font-family:"Instrument Serif", Georgia, serif; font-weight:400; font-size:1.55rem; line-height:1.1; }
  .exhibit-item p { margin:0; font-size:0.98rem; color: #2b2722; }

  .ed-quote { margin: 0 0 18px; padding: 14px 18px; background: var(--paper-2); border-left: 3px solid var(--rule); }
  .ed-quote blockquote { margin:0; font-family:"Instrument Serif", Georgia, serif; font-size: 1.4rem; line-height:1.25; }
  .ed-quote figcaption { margin-top:8px; display:flex; flex-direction:column; gap:2px; }
  .q-src { font-family:"IBM Plex Mono",monospace; font-size:10.5px; color:var(--muted); }
  .q-note { font-size:0.9rem; font-style:italic; color: var(--red); }

  .col-rail { border-left: 1px solid var(--rule-soft); padding-left: 28px; display:flex; flex-direction:column; gap: 24px; }
  .rail-block { border-bottom: 1px solid var(--rule-soft); padding-bottom: 20px; }
  .rail-kicker { font-family:"IBM Plex Mono",monospace; font-size:10.5px; text-transform:uppercase; letter-spacing:0.1em; color: var(--muted); margin-bottom:6px; }
  .rail-title { margin:0 0 8px; font-family:"Instrument Serif", Georgia, serif; font-weight:400; font-size:1.65rem; }
  .rail-copy { margin:0 0 10px; font-size:0.96rem; }
  .sig-move { font-size:0.9rem; padding:10px 12px; background:var(--paper-2); }
  .data-table { width:100%; border-collapse:collapse; font-family:"IBM Plex Mono",monospace; font-size:12px; }
  .data-table th { text-align:left; font-size:10px; color:var(--muted); border-bottom:1px solid var(--rule); padding:5px 4px; }
  .data-table td { padding:6px 4px; border-bottom:1px solid var(--rule-soft); }
  .pos { color: var(--green); font-weight:600; }
  .neg { color: var(--red); font-weight:600; }
  .crazy-line { padding: 8px 0; border-bottom: 1px dashed var(--rule-soft); }
  .cl-tag { font-family:"IBM Plex Mono",monospace; font-size:10px; color: var(--red); font-weight:600; }
  .cl-head { font-weight:600; font-size:0.95rem; }
  .cl-det { font-size:0.86rem; color: var(--muted); }
  .award-line { font-size:0.92rem; margin-bottom:8px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="demo-bar">
    <span><strong>Concept A</strong> — Print Broadsheet Annual</span>
    <div class="demo-tabs">
      <button class="active" data-go="index">Front Page (Index)</button>
      <button data-go="jerred">Jerred</button>
      <button data-go="danny">Danny</button>
      <button data-go="long">Long</button>
    </div>
  </div>

  <section data-view="index">
    <header class="masthead">
      <div class="mast-meta">
        <span>VOL. MMXXVI · ISSUE 01</span>
        <span>SEATTLE, WA · GLITTER BOYS ARCHIVE</span>
        <span>DECEMBER 29, 2026</span>
      </div>
      <h1>The Glamer Annual</h1>
      <p class="mast-sub">A complete forensic accounting of 12,510 Discord messages, 10,459 League of Legends matches, 1,343 hours spent dead, and 77,139 enemy-missing pings.</p>
    </header>

    <section class="ledger-strip">
      <div class="ledger-cell"><div class="l-num">${fmt(g.discord.totalMessages)}</div><div class="l-lbl">Discord Messages</div></div>
      <div class="ledger-cell"><div class="l-num">${fmt(g.lol.uniqueMatches)}</div><div class="l-lbl">LoL Matches</div></div>
      <div class="ledger-cell"><div class="l-num">${fmt(g.lol.totalHours)}h</div><div class="l-lbl">Hours on the Rift</div></div>
      <div class="ledger-cell"><div class="l-num">${fmt(g.lol.totalGrayScreenHours)}h</div><div class="l-lbl">Gray Screen Time</div></div>
      <div class="ledger-cell"><div class="l-num">${fmt(g.lol.totalQuestionPings)}</div><div class="l-lbl">“?” Pings Thrown</div></div>
    </section>

    <div class="front-grid">
      <div>
        <h2 class="sec-head">2026 Complete Roster Index (Click Jerred, Danny, or Long to inspect full profile)</h2>
        <table class="dir-table">
          <thead><tr><th>Glamer</th><th>2026 Diagnosis</th><th>Msgs</th><th>Games</th><th>“?” Pings</th></tr></thead>
          <tbody>
            ${roster.slice(0, 14).map((x: any) => `
              <tr class="${sampleSlugs.includes(x.slug) ? "clickable" : ""}" ${sampleSlugs.includes(x.slug) ? `data-go="${esc(x.slug)}"` : ""}>
                <td><div class="dir-name">${esc(x.displayName)}</div></td>
                <td><div class="dir-arch">${esc(x.ins.archetype)}</div><div style="font-size:0.86rem;color:var(--muted)">${esc(x.ins.archetypeTagline)}</div></td>
                <td class="mono">${x.discord ? fmt(x.discord.totalMessages) : "—"}</td>
                <td class="mono">${x.lol ? fmt(x.lol.totalGames) : "—"}</td>
                <td class="mono">${x.lol ? fmt(x.lol.pings.enemyMissing) : "—"}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <aside>
        <h2 class="sec-head">The 2026 Police Blotter (Crazy Games)</h2>
        ${crazy.serverRecords.slice(0, 7).map((r: any) => `
          <div class="blotter-item">
            <div class="blotter-tag">${esc(r.label)}</div>
            <div class="blotter-who">${esc(r.player)}</div>
            <div class="blotter-stat">${esc(r.stat)}</div>
            <div class="blotter-meta">${esc(r.meta)}</div>
          </div>
        `).join("")}
      </aside>
    </div>
  </section>

  ${samples.map(renderPersonDossier).join("")}
</div>
<script>
  const views = document.querySelectorAll("[data-view]");
  const tabs = document.querySelectorAll(".demo-tabs button");
  function go(id) {
    views.forEach(v => v.hidden = v.getAttribute("data-view") !== id);
    tabs.forEach(b => b.classList.toggle("active", b.getAttribute("data-go") === id));
    window.scrollTo(0, 0);
  }
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-go]");
    if (t) go(t.getAttribute("data-go"));
  });
</script>
</body>
</html>`;
}

// ============================================================================
// CONCEPT B: FULL-BLEED RISOGRAPH POSTER STORY DECK (True Spotify Wrapped Energy)
// ============================================================================
function buildConceptB(): string {
  const j = samples[0]!; // Jerred
  const d = samples[1]!; // Danny

  const buildDeckSlides = (person: any) => {
    const disc = person.discord;
    const l = person.lol;
    const ins = person.ins;
    const q0 = ins.discordInsight?.iconicQuotes?.[0];
    const q1 = ins.discordInsight?.iconicQuotes?.[1];
    const ex0 = ins.discordInsight?.chatExpose?.[0];
    const ex1 = ins.discordInsight?.chatExpose?.[1];
    return [
      `<section class="poster p-vermilion active">
        <div class="p-top"><span>GLAMER 2026 WRAPPED</span><span>01 / 06</span></div>
        <div class="p-hero-block">
          <div class="p-stamp">${esc(ins.archetype)}</div>
          <h1 class="p-giant">${esc(person.displayName).toUpperCase()}</h1>
          <p class="p-sub">${esc(ins.archetypeTagline)}</p>
        </div>
        <div class="p-foot"><span>${fmt(disc?.totalMessages)} MSGS</span><span>${fmt(l?.totalGames)} GAMES</span><span>${fmt(l?.pings?.enemyMissing)} “?” PINGS</span></div>
      </section>`,
      `<section class="poster p-cobalt">
        <div class="p-top"><span>THE GRAY SCREEN BILL</span><span>02 / 06</span></div>
        <div class="p-hero-block">
          <div class="p-mega-num">${l.totalGrayScreenHours}<span>HRS</span></div>
          <h2 class="p-mid">SPENT STARING AT A GRAY SCREEN.</h2>
          <p class="p-sub">${l.grayScreenPct}% of your ${l.totalHoursPlayed} hours on the Rift (#${l.serverGrayScreenRank} in Glitter). ${esc(ins.lolInsight.roast)}</p>
        </div>
        <div class="p-foot"><span>${l.winRate}% WIN RATE</span><span>${l.combat.overallKda} KDA</span><span>${l.combat.pentaKills} PENTAS</span></div>
      </section>`,
      `<section class="poster p-bone">
        <div class="p-top"><span>CAUGHT IN 4K • CASE FILE</span><span>03 / 06</span></div>
        <div class="p-split">
          ${ex0 ? `<div class="p-dossier-box"><div class="p-box-tag">EXHIBIT A</div><h3>${esc(ex0.headline)}</h3><p>${esc(ex0.body)}</p></div>` : ""}
          ${ex1 ? `<div class="p-dossier-box"><div class="p-box-tag">EXHIBIT B</div><h3>${esc(ex1.headline)}</h3><p>${esc(ex1.body)}</p></div>` : ""}
        </div>
        <div class="p-foot"><span>${fmt(disc.totalMessages)} MESSAGES</span><span>PEAK: ${esc(disc.peakMonth.label).toUpperCase()}</span><span>#${esc(disc.topChannels[0]?.name)}</span></div>
      </section>`,
      `<section class="poster p-black">
        <div class="p-top"><span>VERBATIM ARCHIVE RECEIPTS</span><span>04 / 06</span></div>
        <div class="p-quotes">
          ${q0 ? `<div class="p-quote-big"><div class="pq-text">“${esc(q0.text)}”</div><div class="pq-meta">#${esc(q0.channel)} · ${esc(q0.date)} — ${esc(q0.caption)}</div></div>` : ""}
          ${q1 ? `<div class="p-quote-big alt"><div class="pq-text">“${esc(q1.text)}”</div><div class="pq-meta">#${esc(q1.channel)} · ${esc(q1.date)} — ${esc(q1.caption)}</div></div>` : ""}
        </div>
        <div class="p-foot"><span>REAL 2026 CHAT LOGS</span><span>ZERO FABRICATION</span></div>
      </section>`,
      `<section class="poster p-marigold">
        <div class="p-top"><span>CRAZIEST GAMES OF 2026</span><span>05 / 06</span></div>
        <div class="p-crazy-grid">
          ${person.crazy.slice(0, 4).map((cg: any) => `
            <div class="p-crazy-tile">
              <div class="pct-badge">${esc(cg.badge)}</div>
              <div class="pct-head">${esc(cg.headline)}</div>
              <div class="pct-det">${esc(cg.detail)}</div>
              <div class="pct-meta">${esc(cg.meta)}</div>
            </div>
          `).join("")}
        </div>
        <div class="p-foot"><span>SCOUT FOR LOL</span><span>2026 SEASON</span></div>
      </section>`,
      `<section class="poster p-vermilion">
        <div class="p-top"><span>2026 VERDICT</span><span>06 / 06</span></div>
        <div class="p-hero-block">
          <div class="p-stamp">OFFICIAL SUPERLATIVE</div>
          <h2 class="p-mid">${esc(ins.superlatives[0]?.title).toUpperCase()}</h2>
          <p class="p-sub">${esc(ins.superlatives[0]?.reason)}</p>
          <p class="p-sub" style="margin-top:18px;font-weight:700;">${esc(ins.closingToast)}</p>
        </div>
        <div class="p-foot"><span>TOP CHAMP: ${esc(l.topChampions[0]?.name).toUpperCase()}</span><span>GLAMER 2026</span></div>
      </section>`,
    ].join("\n");
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Concept B — Risograph Poster Deck | Glamer 2026</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anton&family=IBM+Plex+Mono:wght@500;700&family=Space+Grotesk:wght@400;600;700&display=swap" />
<style>
  * { box-sizing: border-box; }
  html, body { margin:0; height:100%; background:#0e0e0e; color:#111; font-family:"Space Grotesk",sans-serif; }
  .shell { min-height:100vh; display:flex; flex-direction:column; }
  .topbar { display:flex; justify-content:space-between; align-items:center; padding:12px 24px; background:#0e0e0e; color:#f4efe6; border-bottom:2px solid #2b2b2b; font-family:"IBM Plex Mono",monospace; font-size:12px; text-transform:uppercase; }
  .topbar .btns { display:flex; gap:8px; }
  .topbar button { appearance:none; background:transparent; color:#f4efe6; border:2px solid #f4efe6; padding:5px 12px; font-family:"IBM Plex Mono",monospace; font-size:11px; font-weight:700; text-transform:uppercase; cursor:pointer; }
  .topbar button.active, .topbar button:hover { background:#f5b800; color:#0e0e0e; border-color:#f5b800; }

  /* Index Poster Wall */
  .wall { padding: 32px 28px 64px; background:#f4efe6; color:#0e0e0e; flex:1; }
  .wall-head { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:4px solid #0e0e0e; padding-bottom:18px; margin-bottom:24px; gap:20px; flex-wrap:wrap; }
  .wall-head h1 { margin:0; font-family:"Anton",sans-serif; font-size:clamp(3.2rem,7vw,6rem); line-height:0.9; letter-spacing:0.01em; }
  .wall-totals { display:flex; gap:20px; font-family:"IBM Plex Mono",monospace; font-size:12px; font-weight:700; }
  .poster-wall-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap:16px; }
  .mini-poster { padding:20px; border:3px solid #0e0e0e; box-shadow: 6px 6px 0 #0e0e0e; display:flex; flex-direction:column; justify-content:space-between; min-height:210px; cursor:pointer; transition: transform 0.12s ease; }
  .mini-poster:hover { transform: translate(-3px, -3px); box-shadow: 9px 9px 0 #0e0e0e; }
  .mp-0 { background:#ff3b1f; color:#0e0e0e; }
  .mp-1 { background:#1b3bff; color:#f4efe6; }
  .mp-2 { background:#f5b800; color:#0e0e0e; }
  .mp-3 { background:#0e0e0e; color:#f4efe6; }
  .mp-name { font-family:"Anton",sans-serif; font-size:2.2rem; line-height:0.95; text-transform:uppercase; }
  .mp-arch { margin-top:8px; font-weight:700; font-size:0.95rem; }
  .mp-foot { margin-top:16px; padding-top:10px; border-top:2px solid currentColor; font-family:"IBM Plex Mono",monospace; font-size:11px; font-weight:700; display:flex; justify-content:space-between; }

  /* Full-bleed Story Deck */
  .deck-wrap { flex:1; display:flex; flex-direction:column; }
  .poster { display:none; flex:1; min-height: calc(100vh - 114px); padding: 36px 48px; flex-direction:column; justify-content:space-between; }
  .poster.active { display:flex; }
  .p-vermilion { background:#ff3b1f; color:#0e0e0e; }
  .p-cobalt { background:#1b3bff; color:#f4efe6; }
  .p-bone { background:#f4efe6; color:#0e0e0e; }
  .p-black { background:#0e0e0e; color:#f4efe6; }
  .p-marigold { background:#f5b800; color:#0e0e0e; }

  .p-top, .p-foot { display:flex; justify-content:space-between; font-family:"IBM Plex Mono",monospace; font-size:13px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; }
  .p-top { border-bottom: 3px solid currentColor; padding-bottom: 12px; }
  .p-foot { border-top: 3px solid currentColor; padding-top: 12px; }

  .p-hero-block { max-width: 1000px; }
  .p-stamp { display:inline-block; padding:6px 14px; border:3px solid currentColor; font-family:"IBM Plex Mono",monospace; font-size:13px; font-weight:700; text-transform:uppercase; margin-bottom:16px; }
  .p-giant { margin:0; font-family:"Anton",sans-serif; font-size:clamp(4.5rem, 13vw, 10.5rem); line-height:0.88; letter-spacing:0.01em; }
  .p-mega-num { font-family:"Anton",sans-serif; font-size:clamp(5rem, 14vw, 11rem); line-height:0.85; }
  .p-mega-num span { font-size:0.4em; margin-left:10px; }
  .p-mid { margin:12px 0; font-family:"Anton",sans-serif; font-size:clamp(2.2rem, 5vw, 4.2rem); line-height:0.96; }
  .p-sub { margin:14px 0 0; font-size:1.3rem; line-height:1.4; max-width:760px; font-weight:600; }

  .p-split { display:grid; grid-template-columns: 1fr 1fr; gap:24px; }
  .p-dossier-box { padding:24px; border:3px solid #0e0e0e; background:#fff; box-shadow: 6px 6px 0 #0e0e0e; }
  .p-box-tag { font-family:"IBM Plex Mono",monospace; font-size:11px; font-weight:700; background:#ff3b1f; color:#0e0e0e; display:inline-block; padding:3px 8px; margin-bottom:10px; }
  .p-dossier-box h3 { margin:0 0 8px; font-family:"Anton",sans-serif; font-size:1.8rem; line-height:1.05; text-transform:uppercase; }
  .p-dossier-box p { margin:0; font-size:1rem; line-height:1.48; }

  .p-quotes { display:flex; flex-direction:column; gap:24px; max-width:980px; }
  .p-quote-big { border-left: 8px solid #f5b800; padding-left: 24px; }
  .p-quote-big.alt { border-left-color: #ff3b1f; }
  .pq-text { font-family:"Anton",sans-serif; font-size:clamp(2rem, 4.2vw, 3.4rem); line-height:1.05; }
  .pq-meta { margin-top:10px; font-family:"IBM Plex Mono",monospace; font-size:13px; color:#f5b800; }

  .p-crazy-grid { display:grid; grid-template-columns: 1fr 1fr; gap:18px; }
  .p-crazy-tile { padding:20px; border:3px solid #0e0e0e; background:#f4efe6; box-shadow: 5px 5px 0 #0e0e0e; }
  .pct-badge { font-family:"IBM Plex Mono",monospace; font-size:11px; font-weight:700; color:#ff3b1f; }
  .pct-head { font-family:"Anton",sans-serif; font-size:1.65rem; margin-top:4px; }
  .pct-det { font-size:0.95rem; margin-top:4px; font-weight:600; }
  .pct-meta { font-family:"IBM Plex Mono",monospace; font-size:11px; margin-top:8px; opacity:0.7; }

  .deck-controls { display:flex; justify-content:space-between; align-items:center; padding:12px 24px; background:#0e0e0e; color:#f4efe6; border-top:2px solid #2b2b2b; }
  .deck-controls button { appearance:none; background:#f4efe6; color:#0e0e0e; border:none; padding:9px 20px; font-family:"IBM Plex Mono",monospace; font-weight:700; text-transform:uppercase; cursor:pointer; }
  .deck-controls button.next { background:#ff3b1f; color:#0e0e0e; }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <span><strong>Concept B</strong> — Full-Bleed Risograph Poster Deck</span>
    <div class="btns">
      <button data-tab="wall">Poster Wall (Index)</button>
      <button class="active" data-tab="jerred">Jerred Deck</button>
      <button data-tab="danny">Danny Deck</button>
    </div>
  </header>

  <section class="wall" data-panel="wall" hidden>
    <div class="wall-head">
      <h1>GLAMER 2026<br/>WRAPPED</h1>
      <div class="wall-totals">
        <span>12,510 MSGS</span>
        <span>10,459 GAMES</span>
        <span>77,139 “?” PINGS</span>
        <span>34 PENTAS</span>
      </div>
    </div>
    <div class="poster-wall-grid">
      ${roster.slice(0, 12).map((x: any, i: number) => `
        <div class="mini-poster mp-${i % 4}" data-tab="${x.slug === "danny" ? "danny" : "jerred"}">
          <div>
            <div class="mp-name">${esc(x.displayName)}</div>
            <div class="mp-arch">${esc(x.ins.archetype)}</div>
          </div>
          <div class="mp-foot">
            <span>${x.discord ? `${fmt(x.discord.totalMessages)} MSGS` : "0 MSGS"}</span>
            <span>${x.lol ? `${fmt(x.lol.totalGames)} GAMES` : "CHAT ONLY"}</span>
          </div>
        </div>
      `).join("")}
    </div>
  </section>

  <section class="deck-wrap" data-panel="jerred">
    ${buildDeckSlides(j)}
    <div class="deck-controls">
      <button class="prev">← Prev Slide</button>
      <span style="font-family:'IBM Plex Mono',monospace;font-size:12px;">USE ← / → KEYS OR CLICK TO FLIP POSTERS</span>
      <button class="next">Next Slide →</button>
    </div>
  </section>

  <section class="deck-wrap" data-panel="danny" hidden>
    ${buildDeckSlides(d)}
    <div class="deck-controls">
      <button class="prev">← Prev Slide</button>
      <span style="font-family:'IBM Plex Mono',monospace;font-size:12px;">USE ← / → KEYS OR CLICK TO FLIP POSTERS</span>
      <button class="next">Next Slide →</button>
    </div>
  </section>
</div>
<script>
  const panels = document.querySelectorAll("[data-panel]");
  const tabBtns = document.querySelectorAll(".topbar button");
  function showPanel(id) {
    panels.forEach(p => p.hidden = p.getAttribute("data-panel") !== id);
    tabBtns.forEach(b => b.classList.toggle("active", b.getAttribute("data-tab") === id));
  }
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-tab]");
    if (t) showPanel(t.getAttribute("data-tab"));
  });
  panels.forEach(panel => {
    const slides = Array.from(panel.querySelectorAll(".poster"));
    if (!slides.length) return;
    let idx = 0;
    const render = () => slides.forEach((s, i) => s.classList.toggle("active", i === idx));
    panel.querySelector(".prev")?.addEventListener("click", () => { idx = (idx - 1 + slides.length) % slides.length; render(); });
    panel.querySelector(".next")?.addEventListener("click", () => { idx = (idx + 1) % slides.length; render(); });
  });
  document.addEventListener("keydown", (e) => {
    const activePanel = Array.from(panels).find(p => !p.hidden);
    if (!activePanel) return;
    if (e.key === "ArrowRight") activePanel.querySelector(".next")?.click();
    if (e.key === "ArrowLeft") activePanel.querySelector(".prev")?.click();
  });
</script>
</body>
</html>`;
}

// ============================================================================
// CONCEPT C: DECLASSIFIED CASE FILE / EVIDENCE BINDER (Manila Tabs + Red Stamps)
// ============================================================================
function buildConceptC(): string {
  const j = samples[0]!;
  const d = samples[1]!;
  const renderBinder = (person: any) => `
    <div class="binder" data-subject="${esc(person.slug)}" ${person.slug === "jerred" ? "" : "hidden"}>
      <div class="folder-tabs">
        <button class="ftab active" data-sec="overview">01 / SUBJECT FILE</button>
        <button class="ftab" data-sec="wiretap">02 / WIRE TAP (CHAT)</button>
        <button class="ftab" data-sec="rift">03 / RIFT LOGS &amp; MADNESS</button>
      </div>
      <div class="folder-body">
        <div class="stamp-red">DECLASSIFIED // 2026</div>
        <div class="fsec" data-fsec="overview">
          <div class="meta-grid">
            <div><span class="ml">SUBJECT:</span> <strong>${esc(person.displayName).toUpperCase()}</strong></div>
            <div><span class="ml">HANDLE:</span> @${esc(person.discordUsername)}</div>
            <div><span class="ml">CLASSIFICATION:</span> <mark>${esc(person.ins.archetype)}</mark></div>
            <div><span class="ml">CASE NO.:</span> GLMR-2026-${esc(person.slug).toUpperCase()}</div>
          </div>
          <p class="typewriter-lead">${esc(person.ins.archetypeTagline)} ${esc(person.ins.yearInOneSentence)}</p>
          <div class="evidence-strip">
            <div class="ev-cell"><span>${fmt(person.discord.totalMessages)}</span><label>Intercepted Msgs</label></div>
            <div class="ev-cell"><span>${fmt(person.lol.totalGames)}</span><label>Recorded Matches</label></div>
            <div class="ev-cell"><span>${person.lol.totalGrayScreenHours}h</span><label>Time Dead (#${person.lol.serverGrayScreenRank})</label></div>
            <div class="ev-cell"><span>${fmt(person.lol.pings.enemyMissing)}</span><label>“?” Pings Logged</label></div>
          </div>
          <h3 class="sub-hdr">FORENSIC EXHIBITS</h3>
          ${person.ins.discordInsight.chatExpose.map((ex: any, i: number) => `
            <div class="case-entry">
              <div class="ce-id">EXHIBIT 2026-${String.fromCharCode(65 + i)}</div>
              <div class="ce-title">${esc(ex.headline)}</div>
              <div class="ce-body">${esc(ex.body)}</div>
            </div>
          `).join("")}
        </div>

        <div class="fsec" data-fsec="wiretap" hidden>
          <h3 class="sub-hdr">INTERCEPTED VERBATIM TRANSCRIPTS</h3>
          ${person.ins.discordInsight.iconicQuotes.map((q: any, i: number) => `
            <div class="transcript-row">
              <div class="tr-meta">[LOG #0${i + 1}] ${esc(q.date)} · #${esc(q.channel)}</div>
              <div class="tr-quote"><mark>“${esc(q.text)}”</mark></div>
              <div class="tr-note">ANALYST NOTE: ${esc(q.caption)}</div>
            </div>
          `).join("")}
        </div>

        <div class="fsec" data-fsec="rift" hidden>
          <h3 class="sub-hdr">RIFT TELEMETRY &amp; OUTLIER INCIDENTS</h3>
          <p class="typewriter-lead">${esc(person.ins.lolInsight.roast)}</p>
          <div class="crazy-binder-grid">
            ${person.crazy.map((cg: any) => `
              <div class="index-card">
                <div class="ic-tag">${esc(cg.badge)}</div>
                <div class="ic-title">${esc(cg.headline)}</div>
                <div class="ic-det">${esc(cg.detail)}</div>
                <div class="ic-meta">${esc(cg.meta)}</div>
              </div>
            `).join("")}
          </div>
        </div>
      </div>
    </div>
  `;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Concept C — Forensic Case File | Glamer 2026</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:ital,wght@0,400;0,600;0,700;1,400&family=Oswald:wght@500;700&display=swap" />
<style>
  * { box-sizing:border-box; }
  body { margin:0; background:#d9d0be; color:#1d1a16; font-family:"IBM Plex Mono",monospace; }
  .desk { max-width:1280px; margin:0 auto; padding:24px 28px 64px; }
  .top-strip { display:flex; justify-content:space-between; align-items:center; margin-bottom:20px; padding-bottom:12px; border-bottom:2px solid #1d1a16; font-size:12px; }
  .layout { display:grid; grid-template-columns: 290px 1fr; gap: 24px; align-items:start; }

  .cabinet { background:#efe8d8; border:2px solid #1d1a16; padding:16px; }
  .cab-title { font-family:"Oswald",sans-serif; font-size:1.3rem; letter-spacing:0.06em; border-bottom:2px solid #1d1a16; padding-bottom:8px; margin:0 0 12px; }
  .suspect-btn { display:block; width:100%; text-align:left; background:transparent; border:1px solid rgba(29,26,22,0.25); padding:10px 12px; margin-bottom:8px; font-family:inherit; cursor:pointer; }
  .suspect-btn:hover, .suspect-btn.active { background:#1d1a16; color:#faf5e8; }
  .suspect-btn .s-name { font-family:"Oswald",sans-serif; font-size:1.15rem; letter-spacing:0.03em; }
  .suspect-btn .s-sub { font-size:11px; opacity:0.75; }

  .folder-tabs { display:flex; gap:6px; padding-left:12px; }
  .ftab { appearance:none; background:#e2d7c0; border:2px solid #1d1a16; border-bottom:none; padding:9px 16px; font-family:inherit; font-size:11.5px; font-weight:700; cursor:pointer; }
  .ftab.active { background:#faf6ec; position:relative; top:2px; padding-bottom:11px; }
  .folder-body { position:relative; background:#faf6ec; border:2px solid #1d1a16; padding:28px 32px; box-shadow: 8px 8px 0 rgba(29,26,22,0.18); }
  .stamp-red { position:absolute; top:20px; right:24px; border:3px solid #b91c1c; color:#b91c1c; padding:4px 10px; font-family:"Oswald",sans-serif; font-size:14px; letter-spacing:0.12em; transform:rotate(-6deg); opacity:0.85; }

  .meta-grid { display:grid; grid-template-columns: 1fr 1fr; gap:8px 20px; border-bottom:2px solid #1d1a16; padding-bottom:16px; margin-bottom:18px; font-size:13px; }
  .ml { color:#6b6356; }
  mark { background:#fff07c; padding:1px 5px; }
  .typewriter-lead { font-size:14px; line-height:1.65; margin:0 0 20px; max-width:780px; }

  .evidence-strip { display:grid; grid-template-columns: repeat(4, 1fr); gap:10px; margin-bottom:24px; }
  .ev-cell { border:1px solid #1d1a16; background:#f2ebd9; padding:12px; }
  .ev-cell span { display:block; font-family:"Oswald",sans-serif; font-size:1.9rem; line-height:1; }
  .ev-cell label { font-size:10.5px; text-transform:uppercase; color:#5a5246; }

  .sub-hdr { font-family:"Oswald",sans-serif; font-size:1.15rem; letter-spacing:0.08em; border-bottom:1px solid #1d1a16; padding-bottom:4px; margin:20px 0 12px; }
  .case-entry { padding:12px 14px; border-left:4px solid #b91c1c; background:#f5efe0; margin-bottom:10px; }
  .ce-id { font-size:10.5px; color:#b91c1c; font-weight:700; }
  .ce-title { font-family:"Oswald",sans-serif; font-size:1.2rem; margin:2px 0 4px; }
  .ce-body { font-size:13px; line-height:1.55; }

  .transcript-row { padding:14px 0; border-bottom:1px dashed rgba(29,26,22,0.3); }
  .tr-meta { font-size:11px; color:#6b6356; margin-bottom:6px; }
  .tr-quote { font-size:15px; font-weight:700; line-height:1.45; }
  .tr-note { font-size:12.5px; color:#b91c1c; margin-top:6px; font-style:italic; }

  .crazy-binder-grid { display:grid; grid-template-columns: 1fr 1fr; gap:12px; }
  .index-card { background:#fffdf7; border:1px solid #1d1a16; border-top:4px solid #1d1a16; padding:14px; }
  .ic-tag { font-size:10.5px; font-weight:700; color:#b91c1c; }
  .ic-title { font-family:"Oswald",sans-serif; font-size:1.15rem; margin:3px 0; }
  .ic-det { font-size:12.5px; line-height:1.45; }
  .ic-meta { font-size:11px; color:#6b6356; margin-top:6px; }
</style>
</head>
<body>
<div class="desk">
  <div class="top-strip">
    <span><strong>CONCEPT C</strong> — INVESTIGATIVE CASE FILE / EVIDENCE BINDER</span>
    <span>GLITTER BOYS BUREAU OF INVESTIGATION · FY 2026</span>
  </div>
  <div class="layout">
    <aside class="cabinet">
      <h2 class="cab-title">SUSPECT FILES (36)</h2>
      <button class="suspect-btn active" data-pick="jerred"><div class="s-name">01. JERRED</div><div class="s-sub">557 msgs · 888 games · #1 Gray Screen</div></button>
      <button class="suspect-btn" data-pick="danny"><div class="s-name">02. DANNY</div><div class="s-sub">1,496 msgs · 846 games · 0/19/26 Janna W</div></button>
      ${roster.filter((x: any) => x.slug !== "jerred" && x.slug !== "danny").slice(0, 8).map((x: any, i: number) => `
        <button class="suspect-btn" data-pick="jerred"><div class="s-name">${String(i + 3).padStart(2, "0")}. ${esc(x.displayName).toUpperCase()}</div><div class="s-sub">${x.discord ? fmt(x.discord.totalMessages) + " msgs" : "0 msgs"} · ${x.lol ? fmt(x.lol.totalGames) + " games" : "chat only"}</div></button>
      `).join("")}
    </aside>
    <main>
      ${renderBinder(j)}
      ${renderBinder(d)}
    </main>
  </div>
</div>
<script>
  const binders = document.querySelectorAll(".binder");
  const sbtns = document.querySelectorAll(".suspect-btn");
  sbtns.forEach(btn => btn.addEventListener("click", () => {
    const id = btn.getAttribute("data-pick");
    sbtns.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    binders.forEach(b => b.hidden = b.getAttribute("data-subject") !== id);
  }));
  binders.forEach(b => {
    const tabs = b.querySelectorAll(".ftab");
    const secs = b.querySelectorAll(".fsec");
    tabs.forEach(t => t.addEventListener("click", () => {
      const target = t.getAttribute("data-sec");
      tabs.forEach(x => x.classList.toggle("active", x === t));
      secs.forEach(s => s.hidden = s.getAttribute("data-fsec") !== target);
    }));
  });
</script>
</body>
</html>`;
}

// ============================================================================
// CONCEPT D: RETRO GAME MANUAL & CHARACTER SELECT + THERMAL RECEIPT
// ============================================================================
function buildConceptD(): string {
  const featured = roster.slice(0, 12);
  const dataBlob = JSON.stringify(
    featured.map((x: any) => ({
      slug: x.slug,
      name: x.displayName,
      handle: x.discordUsername || "scout-only",
      arch: x.ins.archetype,
      tag: x.ins.archetypeTagline,
      msgs: x.discord?.totalMessages ?? 0,
      games: x.lol?.totalGames ?? 0,
      wr: x.lol?.winRate ?? 0,
      gray: x.lol?.totalGrayScreenHours ?? 0,
      pings: x.lol?.pings?.enemyMissing ?? 0,
      topChamp: x.lol?.topChampions?.[0]?.name ?? "None",
      roast: x.ins.lolInsight?.roast ?? x.ins.discordInsight?.vibeSummary ?? "",
      quote: x.ins.discordInsight?.iconicQuotes?.[0] ?? null,
      crazy: x.crazy.slice(0, 2),
    })),
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Concept D — Character Select &amp; Thermal Receipt | Glamer 2026</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@600;700&family=IBM+Plex+Mono:wght@400;600;700&display=swap" />
<style>
  * { box-sizing:border-box; }
  body { margin:0; background:#e5e7eb; color:#111318; font-family:"IBM Plex Mono",monospace; }
  .manual { max-width:1320px; margin:0 auto; padding:22px 28px 60px; }
  .hdr { display:flex; justify-content:space-between; align-items:center; background:#111318; color:#f9fafb; padding:14px 20px; margin-bottom:20px; }
  .hdr-title { font-family:"Chakra Petch",sans-serif; font-size:1.5rem; letter-spacing:0.06em; }
  .hdr-sub { font-size:11px; color:#9ca3af; }

  .arena { display:grid; grid-template-columns: 1.15fr 1fr; gap:24px; align-items:start; }
  .select-panel { background:#f9fafb; border:2px solid #111318; padding:18px; }
  .panel-bar { display:flex; justify-content:space-between; font-size:11px; font-weight:700; text-transform:uppercase; border-bottom:2px solid #111318; padding-bottom:8px; margin-bottom:14px; }
  .char-grid { display:grid; grid-template-columns: repeat(3, 1fr); gap:10px; }
  .char-tile { border:2px solid #111318; background:#fff; padding:12px; cursor:pointer; text-align:left; font-family:inherit; transition: background 0.1s; }
  .char-tile:hover { background:#fef08a; }
  .char-tile.active { background:#111318; color:#fff; }
  .ct-num { font-size:10px; opacity:0.65; }
  .ct-name { font-family:"Chakra Petch",sans-serif; font-size:1.25rem; font-weight:700; margin:2px 0; }
  .ct-meta { font-size:10.5px; opacity:0.8; }

  .receipt-col { display:flex; flex-direction:column; gap:18px; }
  .stat-sheet { background:#fff; border:2px solid #111318; padding:20px; }
  .ss-top { display:flex; justify-content:space-between; align-items:baseline; border-bottom:3px solid #111318; padding-bottom:10px; }
  .ss-name { font-family:"Chakra Petch",sans-serif; font-size:2.4rem; line-height:1; text-transform:uppercase; }
  .ss-class { background:#dc2626; color:#fff; padding:3px 9px; font-size:11px; font-weight:700; text-transform:uppercase; }
  .ss-tag { margin:12px 0 16px; font-size:13px; line-height:1.5; }

  .meter-row { display:grid; grid-template-columns: 115px 1fr 68px; gap:10px; align-items:center; margin-bottom:8px; font-size:11.5px; font-weight:700; }
  .meter-track { height:12px; background:#e5e7eb; border:1px solid #111318; }
  .meter-fill { height:100%; background:#2563eb; }
  .meter-fill.red { background:#dc2626; }

  .thermal { background:#fffef7; border:2px dashed #111318; padding:18px 20px; font-size:12.5px; }
  .th-head { text-align:center; border-bottom:1px dashed #111318; padding-bottom:10px; margin-bottom:12px; font-weight:700; }
  .th-quote { font-size:14px; font-weight:700; margin:8px 0; }
  .th-cap { font-size:12px; color:#dc2626; }
  .th-crazy { margin-top:12px; padding-top:10px; border-top:1px dashed #111318; }
</style>
</head>
<body>
<div class="manual">
  <header class="hdr">
    <div>
      <div class="hdr-title">GLAMER 2026 // PLAYER SELECT</div>
      <div class="hdr-sub">CONCEPT D — RETRO GAME MANUAL &amp; THERMAL RECEIPT</div>
    </div>
    <div style="font-size:11px;text-align:right;">12,510 MSGS · 10,459 MATCHES<br/>77,139 “?” PINGS · 34 PENTAS</div>
  </header>

  <div class="arena">
    <section class="select-panel">
      <div class="panel-bar"><span>SELECT FIGHTER (HOVER OR CLICK)</span><span>36 TOTAL ROSTER</span></div>
      <div class="char-grid" id="charGrid"></div>
    </section>

    <section class="receipt-col">
      <div class="stat-sheet" id="statSheet"></div>
      <div class="thermal" id="thermalReceipt"></div>
    </section>
  </div>
</div>
<script>
  const DATA = ${dataBlob};
  const grid = document.getElementById("charGrid");
  const sheet = document.getElementById("statSheet");
  const receipt = document.getElementById("thermalReceipt");
  let active = 0;

  function renderDetail(idx) {
    active = idx;
    const p = DATA[idx];
    document.querySelectorAll(".char-tile").forEach((el, i) => el.classList.toggle("active", i === idx));
    const pct = (v, max) => Math.min(100, Math.round((v / max) * 100));
    sheet.innerHTML = \`
      <div class="ss-top">
        <div class="ss-name">\${p.name}</div>
        <div class="ss-class">\${p.arch}</div>
      </div>
      <p class="ss-tag">\${p.tag}</p>
      <div class="meter-row"><span>CHAT VOL</span><div class="meter-track"><div class="meter-fill" style="width:\${pct(p.msgs,1741)}%"></div></div><span>\${p.msgs.toLocaleString()}</span></div>
      <div class="meter-row"><span>LOL GRIND</span><div class="meter-track"><div class="meter-fill" style="width:\${pct(p.games,1931)}%"></div></div><span>\${p.games.toLocaleString()}</span></div>
      <div class="meter-row"><span>GRAY SCREEN</span><div class="meter-track"><div class="meter-fill red" style="width:\${pct(p.gray,150)}%"></div></div><span>\${p.gray}h</span></div>
      <div class="meter-row"><span>“?” PINGS</span><div class="meter-track"><div class="meter-fill red" style="width:\${pct(p.pings,6500)}%"></div></div><span>\${p.pings.toLocaleString()}</span></div>
      <p style="margin:14px 0 0;font-size:12.5px;line-height:1.55;border-top:1px solid #d1d5db;padding-top:10px;">\${p.roast}</p>
    \`;
    receipt.innerHTML = \`
      <div class="th-head">*** GLITTER BOYS ARCHIVE RECEIPT ***<br/>SUBJECT: \${p.name.toUpperCase()} · TOP CHAMP: \${p.topChamp.toUpperCase()}</div>
      \${p.quote ? \`<div><strong>VERBATIM CHAT RECEIPT (#\${p.quote.channel} · \${p.quote.date}):</strong><div class="th-quote">“\${p.quote.text}”</div><div class="th-cap">→ \${p.quote.caption}</div></div>\` : \`<div>0 DISCORD RECEIPTS — SILENT GRINDER</div>\`}
      \${p.crazy.length ? \`<div class="th-crazy"><strong>OUTLIER MATCHES LOGGED:</strong>\${p.crazy.map(c => \`<div style="margin-top:6px;">[\${c.badge}] \${c.headline} — \${c.detail}</div>\`).join("")}</div>\` : ""}
    \`;
  }

  DATA.forEach((p, i) => {
    const btn = document.createElement("button");
    btn.className = "char-tile";
    btn.innerHTML = \`<div class="ct-num">P\${String(i+1).padStart(2,"0")}</div><div class="ct-name">\${p.name}</div><div class="ct-meta">\${p.msgs}m · \${p.games}g</div>\`;
    btn.addEventListener("mouseenter", () => renderDetail(i));
    btn.addEventListener("click", () => renderDetail(i));
    grid.appendChild(btn);
  });
  renderDetail(6); // Start on Jerred
</script>
</body>
</html>`;
}

fs.writeFileSync(path.join(OUT_DIR, "concept-a.html"), buildConceptA());
fs.writeFileSync(path.join(OUT_DIR, "concept-b.html"), buildConceptB());
fs.writeFileSync(path.join(OUT_DIR, "concept-c.html"), buildConceptC());
fs.writeFileSync(path.join(OUT_DIR, "concept-d.html"), buildConceptD());
console.log("Built 4 UI concepts in", OUT_DIR);
