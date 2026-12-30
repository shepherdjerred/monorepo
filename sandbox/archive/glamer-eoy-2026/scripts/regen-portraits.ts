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
  "Editorial indie zine risograph portrait illustration on warm cream off-white paper (#F4F0E8). " +
  "Bold hand-inked linework, flat 2-3 spot-color halftone screenprint (deep ink black #111113, vermilion orange #F45B2A, Seattle forest green #1A6B4A, or indigo #2E34A6), " +
  "subtle circular editorial stamp/halo motif behind the subject, clean margins, centered bust/shoulders portrait, NO text, NO letters, NO words, NO watermarks, NO photorealism, crisp zine print aesthetic.";

const PORTRAITS: Array<{ slug: string; subject: string }> = [
  {
    slug: "danny",
    subject:
      "A charismatic young Vietnamese man in his mid-20s with short black hair and a cheeky grin, wearing a retro Seattle sports jersey and holding a glowing TV remote and a cold pint glass, sports-bar pirate host energy.",
  },
  {
    slug: "long",
    subject:
      "A cool young Vietnamese man in his mid-20s with stylish dark hair, wearing a sharp streetwear jacket and headphones around his neck, calm tactical strategist aura with subtle geometric chess/rift lines.",
  },
  {
    slug: "chadwick",
    subject:
      "A confident young Black man in his mid-20s with a crisp fade haircut and warm expressive smile, wearing a vintage varsity hoodie and studio headphones, commanding main-character energy.",
  },
  {
    slug: "aaron",
    subject:
      "A stylish young Korean man in his mid-20s with clean modern dark hair and glasses, wearing a minimalist oversized sweater and holding a specialty iced coffee, dry witty commentator vibe.",
  },
  {
    slug: "virmel",
    subject:
      "An expressive young Filipino man in his mid-20s with dark tousled hair and an amused smirk, wearing a casual bomber jacket with a subtle glowing game controller and midnight lightning aura.",
  },
  {
    slug: "jerred",
    subject:
      "A sharp young white man in his mid-20s with short brown hair, wearing a clean Seattle Pacific Northwest flannel over a tee, subtle homelab server rack + pine tree + glowing sword emblem behind him.",
  },
  {
    slug: "zhi",
    subject:
      "A composed young Chinese man in his mid-20s with neat dark hair and focused eyes, wearing a sleek dark zip-up jacket, subtle golden marksman crosshair and precision geometric lines behind him.",
  },
  {
    slug: "edward",
    subject:
      "A thoughtful young Filipino man in his mid-20s with medium dark hair and a knowing calm expression, wearing a cozy knit crewneck, subtle philosopher/strategist constellation rings behind him.",
  },
  {
    slug: "hirza",
    subject:
      "A laid-back young Indonesian man in his mid-20s with dark wavy hair and an easygoing grin, wearing a retro graphic tee and beanie, subtle late-night neon diner and arcade motifs behind him.",
  },
  {
    slug: "nekoryan",
    subject:
      "A cool young Korean man in his mid-20s with trendy dark hair, wearing a cozy hoodie with subtle stylized cat-ear silhouette pins and gaming headset, playful midnight gamer aura.",
  },
  {
    slug: "caitlyn",
    subject:
      "A stylish young white woman in her mid-20s with shoulder-length hair and a confident half-smile, wearing an editorial trench/cardigan and holding an iced matcha, crisp Seattle zine energy.",
  },
  {
    slug: "zach",
    subject:
      "An energetic young white man in his mid-20s with messy light-brown hair and a mischievous grin, wearing a retro sports cap backwards and hoodie, chaotic clutch-play energy.",
  },
  {
    slug: "irfan",
    subject:
      "A cool young Indonesian man in his mid-20s with short dark hair and warm confident expression, wearing a sleek streetwear overshirt, subtle misty Seattle skyline and emerald spark accents.",
  },
  {
    slug: "joel",
    subject:
      "A charismatic young Korean man in his mid-20s with clean parted dark hair, wearing a sharp denim jacket and subtle silver chain, smooth vinyl-era Frank Ocean aesthetic.",
  },
  {
    slug: "sean",
    subject:
      "A chill young Korean man in his mid-20s with neat black hair and relaxed knowing smile, wearing a vintage windbreaker, subtle emerald mist and tactical jungle leaf motifs behind him.",
  },
  {
    slug: "colin",
    subject:
      "A friendly young white man in his mid-20s with short sandy hair and an amused smirk, wearing a classic Pacific Northwest rain shell jacket, subtle compass and coffee cup motif.",
  },
  {
    slug: "dan-kim",
    subject:
      "A sharp young Korean man in his mid-20s with stylish black hair and intense focused gaze, wearing a minimalist mock-neck sweater, dramatic JoJo-style geometric speedlines behind him.",
  },
  {
    slug: "kevin",
    subject:
      "A sleek young East Asian man in his mid-20s with dark hair, wearing a dark techwear hoodie, subtle purple-and-orange void hunter geometric crescent motif behind him.",
  },
  {
    slug: "spencer",
    subject:
      "A confident young white man in his mid-20s with short brown hair, wearing a crisp vintage crewneck sweatshirt, subtle golden archer/marksman emblem rings behind him.",
  },
  {
    slug: "skiup",
    subject:
      "A cool young Vietnamese man in his mid-20s with modern dark hair and a relaxed grin, wearing a streetwear jacket and headphones, subtle glowing rift crest and risograph sunburst behind him.",
  },
  {
    slug: "brian",
    subject:
      "A composed young East Asian man in his mid-20s with neat dark hair and glasses, wearing a clean oversized collared overshirt, subtle emerald and vermilion halftone halo behind him.",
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
      console.log(`OK [${ok + fail}/${PORTRAITS.length}] ${item.slug}`);
    } catch (e) {
      fail++;
      console.error(`FAIL ${item.slug}:`, e);
    }
  }
}

console.log(`Regenerating ${PORTRAITS.length} portraits...`);
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`Done! ok=${ok}, fail=${fail}`);
if (fail > 0) process.exit(1);
