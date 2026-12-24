import path from "node:path";
import { expect, it } from "vitest";

const copyRoot = path.resolve(import.meta.dir, "../promotion/copy");

async function readCopy(file: string) {
  return Bun.file(path.join(copyRoot, file)).text();
}

/** Splits short-descriptions.txt into its named variants. */
function shortVariants(text: string) {
  const variants = new Map<string, string>();
  for (const block of text.trim().split(/\n\s*\n/)) {
    const [name, ...lines] = block.split("\n");
    if (name === undefined || lines.length === 0)
      throw new Error(`Malformed short description block: ${block}`);
    variants.set(name.trim(), lines.join("\n"));
  }
  return variants;
}

// The Storm accepts no money. Every approved listing says so, and Discord
// posts can only use these approved variants.
const longForm = ["directory-description.txt", "pmc-description.bbcode.txt"];

const redditCopy = [
  "reddit-mcservers.md",
  "reddit-minecraftserver.md",
  "reddit-minecraftserverfinder.md",
  "reddit-minecraftservers.md",
  "reddit-minecraftsmps.md",
  "reddit-minecraft-realms.md",
  "reddit-smp.md",
];

it.each(longForm)("%s states that The Storm accepts no money", async (file) => {
  expect(await readCopy(file)).toContain(
    "The Storm accepts no money at all: no store, no donations, no paid ranks, perks, or cosmetics, and nothing pay-to-win.",
  );
});

it.each(redditCopy)(
  "%s describes free play and lists both editions",
  async (file) => {
    const copy = await readCopy(file);
    expect(copy).toMatch(/\bno (?:money|payments)\b/i);
    expect(copy).toMatch(/\bdonations\b/i);
    expect(copy).toContain("`ts-mc.net`");
    expect(copy).toContain("`mc.ts-mc.net`");
    expect(copy).toContain("`19132`");
  },
);

it("keeps links and invites out of the MinecraftServerFinder draft", async () => {
  expect(await readCopy("reddit-minecraftserverfinder.md")).not.toMatch(
    /https?:\/\/|discord(?:app)?\.(?:gg|com)\//i,
  );
});

it.each(["SHORT", "MEDIUM", "LONG"])(
  "the %s short description rules out pay-to-win and donations",
  async (variant) => {
    const copy = shortVariants(await readCopy("short-descriptions.txt")).get(
      variant,
    );
    expect(copy).toMatch(/\b(?:no P2W|no pay-to-win|nothing pay-to-win)\b/i);
    expect(copy).toMatch(/\bno donations\b/i);
  },
);

it("the profile bio and Reddit titles rule out pay-to-win", async () => {
  expect(await readCopy("profile-bio.txt")).toMatch(
    /no P2W, no store, no donations/i,
  );
  const titleCopy = await readCopy("reddit-titles.txt");
  const titles = [...shortVariants(titleCopy).values()];
  expect(titles).toHaveLength(redditCopy.length);
  expect(new Set(titles).size).toBe(titles.length);
  for (const title of titles) expect(title).toMatch(/No P2W/);
});
