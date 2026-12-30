import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const BASE = path.resolve(import.meta.dir, "..");
const OUT_DIR = path.join(BASE, "site/assets/portraits");
fs.mkdirSync(OUT_DIR, { recursive: true });

const API_KEY = process.env.GEMINI_API_KEY;
if (!API_KEY) {
  console.error("Missing GEMINI_API_KEY");
  process.exit(1);
}

const STYLE =
  "Minimalist editorial indie zine risograph emblem illustration on warm cream off-white paper (#F4F0E8). " +
  "Bold clean ink outlines, flat 2-3 spot-color halftone screenprint (deep ink black #111113, vermilion orange #F45B2A, Seattle forest green #1A6B4A, golden ochre #D9A441, or indigo #2E34A6), " +
  "centered inside a delicate concentric geometric circle/halo stamp motif like a collector vinyl sticker. " +
  "STRICT RULE: NO human faces, NO realistic humans, NO skin tones, NO eyes/noses/mouths on any human, NO text, NO letters, NO words, NO numbers, NO watermarks. Pure iconic object, creature, or solid-black graphic silhouette art.";

const PORTRAITS: Array<{ slug: string; subject: string }> = [
  {
    slug: "danny",
    subject:
      "A foaming vintage pint glass crossed with a chunky pirate TV remote and rabbit-ear antenna broadcasting lightning bolts, unlicensed sports bar emblem.",
  },
  {
    slug: "brandon",
    subject:
      "A sleek solid-black hooded silhouette profile wearing golden studio headphones surrounded by sharp geometric radar sonar rings and exclamation sparks, zero facial features.",
  },
  {
    slug: "long",
    subject:
      "A heavy iron royal crown resting atop an ornate leather-bound fantasy ledger and a double-headed battle axe, strict dictator emblem.",
  },
  {
    slug: "chadwick",
    subject:
      "A shadowy nocturnal street-rat cryptid silhouette wearing a tactical crossbow quiver and glowing emerald goggles in mist, zero human face.",
  },
  {
    slug: "aaron",
    subject:
      "A vintage mechanical fountain pen slicing through a 5x5 abstract grid of green and gold risograph tiles beside an iced coffee cup and katana hilt.",
  },
  {
    slug: "virmel",
    subject:
      "A dramatic fan of three glowing gold, red, and blue tarot playing cards floating above an ornate vintage microphone and owl crest.",
  },
  {
    slug: "jerred",
    subject:
      "A Pacific Northwest Douglas fir pine tree fused with a glowing homelab server rack, an hourglass dripping sand, and a broadsword behind it.",
  },
  {
    slug: "zhi",
    subject:
      "A heavy cast-iron barbell plate framed inside a precision golden sniper crosshair reticle with radiating geometric burst lines.",
  },
  {
    slug: "edward",
    subject:
      "A glowing disco ball suspended inside an ornate brass astrolabe with a sleek ghostly lantern and confetti sparks.",
  },
  {
    slug: "hirza",
    subject:
      "A massive armored iron juggernaut helmet resting on a vintage handheld game console with sleepy floating crescent moons and stars.",
  },
  {
    slug: "nekoryan",
    subject:
      "A sleek black geometric cat silhouette wearing a tiny crown perched on a rugged off-road tire with glowing purple claw marks.",
  },
  {
    slug: "caitlyn",
    subject:
      "A crystalline pink ward lantern surrounded by floating musical treble notes, sparkling stars, and an iced matcha cup.",
  },
  {
    slug: "zach",
    subject:
      "A cracked marble classical bust of a howling wolf with an hourglass halo and glowing golden question-mark-free spiral clouds.",
  },
  {
    slug: "irfan",
    subject:
      "A dramatic pair of crossed vintage flintlock pistols dissolving into a puff of emerald smoke with an open exit door silhouette.",
  },
  {
    slug: "wanye",
    subject:
      "A brutalist chrome clockwork automaton helmet with glowing crimson visor slit, crossed twin battle axes, and a 3 AM crescent moon.",
  },
  {
    slug: "nicole",
    subject:
      "A giant whimsical forged-steel warhammer tied with a sparkling prism ribbon and a magnifying glass over colorful geometric tiles.",
  },
  {
    slug: "dan",
    subject:
      "A spinning vintage vinyl turntable record with a glowing neon gladiator colosseum ring and teardrop crystal floating above the tonearm.",
  },
  {
    slug: "joel",
    subject:
      "A solemn stone castle turret split cleanly in half by a glowing ghostly greatsword with drifting autumn leaves and silent waves.",
  },
  {
    slug: "sean",
    subject:
      "A fierce geometric red-and-black falcon crest gripping a glowing football and vintage stadium megaphone inside a fiery sunburst.",
  },
  {
    slug: "colin",
    subject:
      "A retro brass referee whistle and stadium clipboard framed by Seattle rain clouds, pine needles, and deep navy-and-green chevrons.",
  },
  {
    slug: "kendrick",
    subject:
      "An overflowing oak tavern barrel exploding with frothy amber waves inside a spinning 8-point compass wheel.",
  },
  {
    slug: "dan-kim",
    subject:
      "A mischievous nocturnal goblin mask with glowing golden eyes perched on a glowing arcade joystick under a 3 AM crescent moon.",
  },
  {
    slug: "alucard",
    subject:
      "A gothic vampire bat with outstretched crimson-lined wings clutching twin curved daggers inside a blood-red crescent moon and rose petals.",
  },
  {
    slug: "kevin",
    subject:
      "A feral shadowy void-panther crest with glowing violet claws slashing through concentric indigo rings.",
  },
  {
    slug: "francesca",
    subject:
      "A golden ornate leather briefcase overflowing with glowing emerald vision-ward lanterns and celestial healing stars.",
  },
  {
    slug: "spencer",
    subject:
      "A sleek blindfolded marble archer's bow nocking a glowing golden arrow inside concentric target rings.",
  },
  {
    slug: "iminatunnel",
    subject:
      "A dramatic arched concrete highway tunnel silhouette with blazing vermilion headlights and radio broadcast waves bursting outward.",
  },
  {
    slug: "rowel",
    subject:
      "A jagged golden lightning bolt striking a glowing crystal jungle relic inside a sleek robotic geometric frame.",
  },
  {
    slug: "skiup",
    subject:
      "A minimalist red-and-white vintage pocket monster orb crowned with a tiny golden trophy and calm geometric sunbeams.",
  },
  {
    slug: "powsilco",
    subject:
      "A vintage brass shipping compass, stacked parcel boxes, and a slick golden ticket stub wrapped in bold editorial halftone lines.",
  },
  {
    slug: "brian",
    subject:
      "A playful ghostly white-and-indigo phantom silhouette drifting out of a checkered puzzle board wearing round spectacles, zero human face.",
  },
  {
    slug: "penusbutter",
    subject:
      "A vintage glass jar with a golden swirl emblem and an ornate brass megaphone radiating concentric sound waves.",
  },
  {
    slug: "daepie1016",
    subject:
      "A balanced antique brass ledger scale weighing a golden football trophy against a vintage mechanical calculator.",
  },
  {
    slug: "necr-sism",
    subject:
      "A stylish pair of retro summer sunglasses reflecting a golden sunset horizon with a single crisp VIP pass lanyard.",
  },
  {
    slug: "jeffery",
    subject:
      "A rugged vintage canvas hiking backpack with a glowing respawn hourglass strapped to the side and a tiny passenger flag.",
  },
];

async function generateOne(item: { slug: string; subject: string }): Promise<void> {
  const prompt = `${item.subject} ${STYLE}`;
  const models = ["gemini-3.1-flash-image-preview", "gemini-2.5-flash-image"];
  let lastErr: unknown = null;

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${API_KEY}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                responseModalities: ["IMAGE"],
              },
            }),
          },
        );
        if (!res.ok) {
          const txt = await res.text();
          throw new Error(`${model} HTTP ${res.status}: ${txt.slice(0, 180)}`);
        }
        const json: any = await res.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find((p: any) => p.inlineData?.data);
        if (!imgPart) throw new Error(`${model} no inlineData`);

        const buf = Buffer.from(imgPart.inlineData.data, "base64");
        const tmpPath = path.join(OUT_DIR, `${item.slug}.tmp.png`);
        const outPath = path.join(OUT_DIR, `${item.slug}.jpg`);
        fs.writeFileSync(tmpPath, buf);
        execFileSync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "84", "-Z", "512", tmpPath, "--out", outPath], {
          stdio: "ignore",
        });
        fs.unlinkSync(tmpPath);
        return;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

const CONCURRENCY = 8;
let idx = 0;
let ok = 0;
let fail = 0;

async function worker() {
  while (idx < PORTRAITS.length) {
    const item = PORTRAITS[idx++];
    try {
      await generateOne(item);
      ok++;
      if (ok % 7 === 0 || ok + fail === PORTRAITS.length) {
        console.log(`Progress: ${ok + fail}/${PORTRAITS.length} (ok=${ok}, fail=${fail})`);
      }
    } catch (e) {
      fail++;
      console.error(`FAIL ${item.slug}:`, e);
    }
  }
}

console.log(`Generating ${PORTRAITS.length} non-human risograph emblem portraits (keeping lisa.jpg)...`);
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`Done! ok=${ok}, fail=${fail}`);
if (fail > 0) process.exit(1);
