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
const longForm = [
  "directory-description.txt",
  "pmc-description.bbcode.txt",
  "reddit-mcservers.md",
  "reddit-minecraftserver.md",
];

it.each(longForm)("%s states that The Storm accepts no money", async (file) => {
  expect(await readCopy(file)).toContain(
    "The Storm accepts no money at all: no store, no donations, no paid ranks, perks, or cosmetics, and nothing pay-to-win.",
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
  const titles = titleCopy
    .split("\n")
    .filter((line) => line.startsWith("The Storm"));
  expect(titles).toHaveLength(2);
  for (const title of titles) expect(title).toMatch(/No P2W/);
});
