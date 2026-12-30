import fs from "node:fs";
import path from "node:path";

const BASE = path.resolve(import.meta.dir, "..");
const DATA_DIR = path.join(BASE, "data");
const BG_OUT = path.join(BASE, "site", "assets", "bgs");
fs.mkdirSync(BG_OUT, { recursive: true });

const API_KEY = process.env.GEMINI_API_KEY;
if (!API_KEY) {
  console.error("Missing GEMINI_API_KEY");
  process.exit(1);
}

const stats = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "computed-stats.json"), "utf8"));
const insights: Record<string, any> = {};
for (let i = 0; i < 6; i++) {
  Object.assign(insights, JSON.parse(fs.readFileSync(path.join(DATA_DIR, "insights-v2", `batch-${i}.json`), "utf8")));
}
const pokemon = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pokemon.json"), "utf8"));

type Job = {
  id: string;
  outFile: string;
  prompt: string;
};

const LIGHT_PALETTES = [
  "soft warm bone paper (#f5f1e8) with whisper-light burnt tangerine and pine-green corner accents",
  "soft warm bone paper (#f5f1e8) with whisper-light marigold and crimson corner washes",
  "soft overcast mist paper (#e9eeea) with faint sage fern and charcoal halftone corner edges",
  "soft warm bone paper (#f5f1e8) with whisper-light royal indigo and antique gold geometric corner lines",
];
const DARK_PALETTES = [
  "deep matte obsidian (#111214) with ultra-subtle dark emerald and antique gold halftone corner lines",
  "deep matte stadium navy (#101726) with ultra-subtle bronze filigree and faint grid lines near the edges",
  "deep royal indigo (#1a163d) with ultra-subtle matte gold geometric corner rings and faint halftone texture",
  "deep Pacific Northwest pine (#102a1d) with ultra-subtle misty sage botanical silhouettes along the outer edges",
];

const jobs: Job[] = [];
stats.people.forEach((p: any, idx: number) => {
  const ins = insights[p.slug];
  const pk = pokemon[p.slug];
  const themeHint = `${ins?.archetype ?? "gamer"} / ${pk?.pokemon ?? "totem"} / ${p.lol?.topChampions?.[0]?.name ?? "chat"}`;

  jobs.push({
    id: `${p.slug}-light`,
    outFile: path.join(BG_OUT, `${p.slug}-light.jpg`),
    prompt: `Ultra-minimal, very low-contrast full-bleed risograph paper background texture (STRICTLY NO text, NO letters, NO numbers, NO central objects). ${LIGHT_PALETTES[idx % LIGHT_PALETTES.length]}. Keep the middle 80% completely open, clean, and quiet for dark text readability; place only faint, tasteful abstract screenprint geometric/botanical framing whispers inspired by "${themeHint}" along the outer edges and corners. Calm editorial zine paper aesthetic.`,
  });

  jobs.push({
    id: `${p.slug}-dark`,
    outFile: path.join(BG_OUT, `${p.slug}-dark.jpg`),
    prompt: `Ultra-minimal, very low-contrast full-bleed dark editorial risograph background texture (STRICTLY NO text, NO letters, NO numbers, NO bright neon glow, NO central objects). ${DARK_PALETTES[idx % DARK_PALETTES.length]}. Keep the middle 80% very dark, calm, and uncluttered for light text readability; place only subtle abstract geometric/halftone screenprint whispers inspired by "${themeHint}" near the outer corners and borders.`,
  });
});

const todo = jobs.filter((j) => !fs.existsSync(j.outFile));
console.log(`Total per-person BG jobs: ${jobs.length} | Remaining: ${todo.length}`);

const MODELS = ["gemini-3.1-flash-image", "gemini-2.5-flash-image"];

async function generateOne(job: Job): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const model = MODELS[attempt % MODELS.length]!;
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY! },
          body: JSON.stringify({
            contents: [{ parts: [{ text: job.prompt }] }],
            generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "16:9" } },
          }),
        },
      );
      if (!res.ok) {
        if (res.status === 429 || res.status === 503 || res.status === 500) {
          await Bun.sleep(1500 * (attempt + 1));
          continue;
        }
        return false;
      }
      const data = (await res.json()) as any;
      const imgPart = (data.candidates?.[0]?.content?.parts || []).find((pt: any) => pt.inlineData?.data);
      if (!imgPart) { await Bun.sleep(1000); continue; }
      const buf = Buffer.from(imgPart.inlineData.data, "base64");
      const tmpPath = job.outFile + ".raw";
      fs.writeFileSync(tmpPath, buf);
      const proc = Bun.spawnSync(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "72", "-Z", "960", tmpPath, "--out", job.outFile]);
      fs.rmSync(tmpPath, { force: true });
      if (proc.exitCode === 0 && fs.existsSync(job.outFile)) return true;
    } catch {
      await Bun.sleep(1500 * (attempt + 1));
    }
  }
  console.error(`EXHAUSTED ${job.id}`);
  return false;
}

const CONCURRENCY = 8;
let cursor = 0, okCount = 0, failCount = 0;

async function worker() {
  while (true) {
    const idx = cursor++;
    if (idx >= todo.length) return;
    const ok = await generateOne(todo[idx]!);
    if (ok) okCount++; else failCount++;
    if ((okCount + failCount) % 12 === 0 || okCount + failCount === todo.length) {
      console.log(`BG Progress: ${okCount + failCount}/${todo.length} (ok=${okCount}, fail=${failCount})`);
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`Done! ok=${okCount}, fail=${failCount}`);
