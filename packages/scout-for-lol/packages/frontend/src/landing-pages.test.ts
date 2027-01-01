import { describe, expect, test } from "vitest";
import { RegionSchema } from "@scout-for-lol/data/model/riot/league-account.ts";
import { buildFaqPageSchema } from "#src/lib/faq-schema.ts";
import { LIVE_REGIONS } from "#src/lib/live-regions.ts";
import { LLMS_TEXT } from "#src/lib/llms-text.ts";

const discordBotPage = await Bun.file(
  new URL("pages/league-of-legends-discord-bot.astro", import.meta.url),
).text();
const zoeComparePage = await Bun.file(
  new URL("pages/compare/zoe-alternative.astro", import.meta.url),
).text();
const footer = await Bun.file(
  new URL("components/layout/Footer.astro", import.meta.url),
).text();

describe("SEO and AI-search landing pages", () => {
  test("buildFaqPageSchema emits valid FAQPage JSON-LD", () => {
    expect(
      buildFaqPageSchema([
        { question: "Is Scout free?", answer: "Yes, Scout is free." },
      ]),
    ).toEqual({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: "Is Scout free?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Yes, Scout is free.",
          },
        },
      ],
    });
  });

  test("footer links cleanly to the new landing pages", () => {
    expect(footer).toContain('href="/league-of-legends-discord-bot/"');
    expect(footer).toContain('href="/compare/zoe-alternative/"');
    expect(footer).toContain('href="/getting-started/"');
  });

  test("lists every live region, without PBE", () => {
    expect(LIVE_REGIONS).toHaveLength(RegionSchema.options.length - 1);
    expect(LIVE_REGIONS.map((region) => region.code)).not.toContain("PBE");
    for (const code of ["TR", "VN", "TW"]) {
      expect(LIVE_REGIONS.map((region) => region.code)).toContain(code);
    }
  });

  test("league-of-legends-discord-bot page covers core positioning, live regions, and FAQPage JSON-LD", () => {
    expect(discordBotPage).toContain("buildFaqPageSchema(faqs)");
    expect(discordBotPage).toContain("APP_LOGIN_URL");
    expect(discordBotPage).toContain("Friend Suggestions");
    expect(discordBotPage).toContain("Queue Filtering");
    expect(discordBotPage).toContain("Weekly Recaps");
    expect(discordBotPage).toContain("LIVE_REGIONS.map");
  });

  test("compare/zoe-alternative page provides factual comparison, responsive table, and FAQPage JSON-LD", () => {
    expect(zoeComparePage).toContain("buildFaqPageSchema(faqs)");
    expect(zoeComparePage).toContain("APP_LOGIN_URL");
    expect(zoeComparePage).toContain('role="region"');
    expect(zoeComparePage).toContain("container-type: inline-size");
    expect(zoeComparePage).toContain("Friend Suggestions");
    expect(zoeComparePage).toContain("Queue Filters (Exclude ARAM)");
    expect(zoeComparePage).toContain("Post Controls");
    expect(zoeComparePage).toContain("Explore AI Q&A");
  });

  test("llms.txt indexes the new landing pages and live Riot regions", () => {
    expect(LLMS_TEXT).toContain(
      "https://scout-for-lol.com/league-of-legends-discord-bot/",
    );
    expect(LLMS_TEXT).toContain(
      "https://scout-for-lol.com/compare/zoe-alternative/",
    );
    expect(LLMS_TEXT).toContain(
      `${LIVE_REGIONS.length.toString()} Riot platform regions`,
    );
  });
});
