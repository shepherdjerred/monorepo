import fs from "node:fs";
import path from "node:path";

const BASE = path.resolve(import.meta.dir, "..");
const DATA_DIR = path.join(BASE, "data");
const OUT_DIR = path.join(BASE, "site", "assets", "slides");
fs.mkdirSync(OUT_DIR, { recursive: true });

const API_KEY = process.env.GEMINI_API_KEY;
if (!API_KEY) {
  console.error("Missing GEMINI_API_KEY env var");
  process.exit(1);
}

const stats = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "computed-stats.json"), "utf8"));
const insights: Record<string, any> = {};
const profiles: Record<string, any> = {};
for (let i = 0; i < 6; i++) {
  Object.assign(insights, JSON.parse(fs.readFileSync(path.join(DATA_DIR, "insights-v2", `batch-${i}.json`), "utf8")));
  Object.assign(profiles, JSON.parse(fs.readFileSync(path.join(DATA_DIR, "profiles", `batch-${i}.json`), "utf8")));
}

type Job = {
  slug: string;
  slot: "chat" | "stand" | "rift";
  outFile: string;
  aspectRatio: string;
  prompt: string;
};

const jobs: Job[] = [];

for (const p of stats.people) {
  const ins = insights[p.slug];
  const pf = profiles[p.slug];
  const d = p.discord;
  const l = p.lol;
  const showDiscord = Boolean(d && d.totalMessages >= 5 && ins.discordInsight);
  const showLol = Boolean(l && ins.lolInsight);

  // 1. Seattle / Chat Rhythm visual (for Discord-active people)
  if (showDiscord) {
    const topics = (ins.discordInsight.topTopics || []).slice(0, 3).join(", ");
    const timeVibe = d.nightOwlPct >= 25 ? "late-night crescent moon and glowing desk lamp" : "overcast Pacific Northwest daytime rain and evergreens";
    jobs.push({
      slug: p.slug,
      slot: "chat",
      outFile: path.join(OUT_DIR, `${p.slug}-chat.jpg`),
      aspectRatio: "16:9",
      prompt: `Minimalist 2-color editorial risograph screenprint spot illustration (STRICTLY NO text, NO letters, NO numbers, NO words). Soft overcast mist paper (#e9eeea) with deep pine green (#102a1d) ink and muted sage accents, generous negative space. Visual metaphor for "${ins.discordInsight.chatPersona}" featuring ${timeVibe} with subtle symbolic objects hinting at: ${topics}. Flat graphic printmaking style, calm and refined, NOT cluttered, NOT photorealistic.`,
    });

    // 2. JoJo Stand / Persona visual
    jobs.push({
      slug: p.slug,
      slot: "stand",
      outFile: path.join(OUT_DIR, `${p.slug}-stand.jpg`),
      aspectRatio: "4:3",
      prompt: `Minimalist editorial graphic screenprint illustration (STRICTLY NO text, NO letters, NO numbers, NO words) inspired by Hirohiko Araki art books. Deep royal indigo (#1a163d) background with crisp matte gold (#e8c547) and coral-rose (#f43f5e) flat linework. Symbolic Stand emblem representing "${ins.archetype}" and "${ins.discordInsight.chatPersona}" — combine a geometric Joestar five-pointed star, sleek diagonal speed-lines, and 1-2 stylized symbolic motifs from: ${topics}. Generous negative space, flat risograph print style, NO neon glow.`,
    });
  } else {
    // LoL-only people get a unique JoJo/Profile emblem for their AI Profile Guess slide
    jobs.push({
      slug: p.slug,
      slot: "stand",
      outFile: path.join(OUT_DIR, `${p.slug}-stand.jpg`),
      aspectRatio: "4:3",
      prompt: `Minimalist editorial graphic screenprint illustration (STRICTLY NO text, NO letters, NO numbers, NO words) inspired by Hirohiko Araki art books. Deep royal indigo (#1a163d) background with crisp matte gold (#e8c547) and coral-rose (#f43f5e) flat linework. Symbolic Stand emblem representing "${ins.archetype}" (${pf?.guessedJob ?? "mysterious silent gamer"}) with a geometric five-pointed star, diagonal speed-lines, and a subtle stylized weapon/totem for ${l?.topChampions?.[0]?.name ?? "warrior"}. Flat risograph print, generous negative space.`,
    });
  }

  // 3. Madden × LoL Rift Playbook visual (for LoL players)
  if (showLol) {
    const topChamp = l.topChampions?.[0]?.name ?? "champion";
    const secondChamp = l.topChampions?.[1]?.name ?? "";
    const vibe =
      l.totalGrayScreenHours >= 80
        ? "a cracked hourglass and respawn skull silhouette"
        : l.pings.enemyMissing >= 3000
          ? "concentric radar-ping rings and tactical arrows"
          : l.combat.controlWards >= 1000
            ? "glowing geometric eye-ward lanterns"
            : "a minimalist championship trophy and crown";
    jobs.push({
      slug: p.slug,
      slot: "rift",
      outFile: path.join(OUT_DIR, `${p.slug}-rift.jpg`),
      aspectRatio: "16:9",
      prompt: `Minimalist editorial screenprint graphic (STRICTLY NO text, NO letters, NO numbers, NO words) on deep matte stadium navy (#101726) with fine antique gold (#c8aa6e) Hextech filigree and crisp chalk-white football playbook X-and-O arrows. Central symbolic emblem for "${ins.lolInsight.riftPersona}" inspired by League champion ${topChamp}${secondChamp ? ` and ${secondChamp}` : ""}, incorporating ${vibe}. Flat screenprint aesthetic, generous negative space, NO 3D renders, NO glow.`,
    });
  }
}

const todo = jobs.filter((j) => !fs.existsSync(j.outFile));
console.log(`Total slide art jobs: ${jobs.length} | Remaining to generate: ${todo.length}`);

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
        const errTxt = await res.text();
        console.error(`FAIL ${job.slug}-${job.slot} (${model} ${res.status}): ${errTxt.slice(0, 140)}`);
        return false;
      }
      const data = (await res.json()) as any;
      const parts = data.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((pt: any) => pt.inlineData?.data);
      if (!imgPart) {
        await Bun.sleep(1000);
        continue;
      }
      const buf = Buffer.from(imgPart.inlineData.data, "base64");
      const tmpPath = job.outFile + ".raw";
      fs.writeFileSync(tmpPath, buf);
      // Convert & resize cleanly via sips to 800px JPEG q=80
      const proc = Bun.spawnSync(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", "800", tmpPath, "--out", job.outFile]);
      fs.rmSync(tmpPath, { force: true });
      if (proc.exitCode === 0 && fs.existsSync(job.outFile)) {
        return true;
      }
    } catch (e: any) {
      await Bun.sleep(1500 * (attempt + 1));
    }
  }
  console.error(`EXHAUSTED ${job.slug}-${job.slot}`);
  return false;
}

const CONCURRENCY = 8;
let cursor = 0;
let doneCount = 0;
let failCount = 0;

async function worker() {
  while (true) {
    const idx = cursor++;
    if (idx >= todo.length) return;
    const job = todo[idx]!;
    const ok = await generateOne(job);
    if (ok) doneCount++;
    else failCount++;
    if ((doneCount + failCount) % 10 === 0 || doneCount + failCount === todo.length) {
      console.log(`Progress: ${doneCount + failCount}/${todo.length} (ok=${doneCount}, fail=${failCount})`);
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`Finished! ok=${doneCount}, fail=${failCount}, totalFiles=${fs.readdirSync(OUT_DIR).filter((f) => f.endsWith(".jpg")).length}`);
