import fs from "node:fs";
import path from "node:path";

const BASE = path.resolve(import.meta.dir, "..");
const DATA_DIR = path.join(BASE, "data");
const POKEMON_OUT = path.join(BASE, "site", "assets", "pokemon");
const ASSETS_OUT = path.join(BASE, "site", "assets");
fs.mkdirSync(POKEMON_OUT, { recursive: true });

const API_KEY = process.env.GEMINI_API_KEY;
if (!API_KEY) {
  console.error("Missing GEMINI_API_KEY");
  process.exit(1);
}

const pokemonData = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pokemon.json"), "utf8"));

type Job = {
  id: string;
  outFile: string;
  aspectRatio: string;
  maxEdge: number;
  prompt: string;
};

const jobs: Job[] = [
  {
    id: "yearbook-banner",
    outFile: path.join(ASSETS_OUT, "yearbook-banner.jpg"),
    aspectRatio: "16:9",
    maxEdge: 1000,
    prompt: "Minimalist editorial risograph screenprint illustration (STRICTLY NO text, NO letters, NO numbers, NO words) for a 2026 high-school-meets-zine yearbook awards cover. Warm bone paper (#f5f1e8) with burnt tangerine (#f07427), pine green (#102a1d), crimson (#c82829), and ink black. Depicts a sleek minimalist gold trophy cup, a classic wooden gavel, a graduation tassel, and subtle halftone starbursts arranged in a calm Swiss editorial composition with generous negative space.",
  },
  {
    id: "compare-banner",
    outFile: path.join(ASSETS_OUT, "compare-banner.jpg"),
    aspectRatio: "16:9",
    maxEdge: 1000,
    prompt: "Minimalist editorial risograph screenprint illustration (STRICTLY NO text, NO letters, NO numbers, NO words) for a head-to-head player versus matchup page. Warm bone paper (#f5f1e8) split diagonally by crisp burnt tangerine (#f07427) and royal indigo (#1a163d) geometric shapes with crossed retro game controllers, a subtle lightning bolt motif, and ink-black halftone print grain. Clean, balanced, zero clutter.",
  },
];

const TYPE_COLORS: Record<string, string> = {
  FIRE: "burnt tangerine (#f07427) and crimson (#c82829)",
  WATER: "royal indigo (#1a163d) and teal",
  GRASS: "pine green (#102a1d) and sage (#16a34a)",
  ELECTRIC: "marigold (#e8c547) and ink black",
  PSYCHIC: "coral-rose (#f43f5e) and royal indigo (#1a163d)",
  GHOST: "royal indigo (#1a163d) and coral-rose (#f43f5e)",
  DARK: "deep ink black and crimson (#c82829)",
  FIGHTING: "crimson (#c82829) and burnt tangerine (#f07427)",
  STEEL: "slate navy (#101726) and antique gold (#c8aa6e)",
  DRAGON: "royal indigo (#1a163d) and marigold (#e8c547)",
  FAIRY: "coral-rose (#f43f5e) and warm gold (#e8c547)",
  POISON: "royal indigo (#1a163d) and sage green (#16a34a)",
  NORMAL: "warm tangerine (#f07427) and pine green (#102a1d)",
  GROUND: "burnt tangerine (#f07427) and antique gold (#c8aa6e)",
  ROCK: "antique gold (#c8aa6e) and deep pine (#102a1d)",
  ICE: "overcast mist blue and royal indigo (#1a163d)",
  BUG: "pine green (#102a1d) and marigold (#e8c547)",
  FLYING: "royal indigo (#1a163d) and burnt tangerine (#f07427)",
};

for (const [slug, pk] of Object.entries<any>(pokemonData)) {
  const mainType = (pk.types?.[0] || "NORMAL").toUpperCase();
  const palette = TYPE_COLORS[mainType] || TYPE_COLORS.NORMAL;
  jobs.push({
    id: `pokemon-${slug}`,
    outFile: path.join(POKEMON_OUT, `${slug}.jpg`),
    aspectRatio: "1:1",
    maxEdge: 512,
    prompt: `Minimalist 1:1 editorial risograph screenprint illustration (STRICTLY NO text, NO letters, NO numbers, NO Pokéball logos with text). Warm bone paper (#f5f1e8) with bold ink-black printmaking outlines, subtle halftone grain, and ${palette} inks. Depicts the Pokémon ${pk.pokemon} in a charming, stylized editorial zine art style: ${pk.visualPrompt}. Flat graphic screenprint aesthetic, generous breathing room, NOT 3D, NOT photorealistic.`,
  });
}

const todo = jobs.filter((j) => !fs.existsSync(j.outFile));
console.log(`Total Pokémon + banner jobs: ${jobs.length} | Remaining: ${todo.length}`);

const MODELS = ["gemini-3.1-flash-image", "gemini-2.5-flash-image"];

async function generateOne(job: Job): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const model = MODELS[attempt % MODELS.length]!;
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": API_KEY!,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: job.prompt }] }],
            generationConfig: {
              responseModalities: ["IMAGE"],
              imageConfig: { aspectRatio: job.aspectRatio },
            },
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
      if (!imgPart) {
        await Bun.sleep(1000);
        continue;
      }
      const buf = Buffer.from(imgPart.inlineData.data, "base64");
      const tmpPath = job.outFile + ".raw";
      fs.writeFileSync(tmpPath, buf);
      const proc = Bun.spawnSync(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "82", "-Z", String(job.maxEdge), tmpPath, "--out", job.outFile]);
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
let cursor = 0;
let okCount = 0;
let failCount = 0;

async function worker() {
  while (true) {
    const idx = cursor++;
    if (idx >= todo.length) return;
    const ok = await generateOne(todo[idx]!);
    if (ok) okCount++;
    else failCount++;
    if ((okCount + failCount) % 8 === 0 || okCount + failCount === todo.length) {
      console.log(`Progress: ${okCount + failCount}/${todo.length} (ok=${okCount}, fail=${failCount})`);
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`Done! ok=${okCount}, fail=${failCount}`);
