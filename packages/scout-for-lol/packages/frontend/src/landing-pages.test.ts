import { describe, expect, test } from "vitest";
import { buildFaqPageSchema } from "#src/lib/faq-schema.ts";

const homepage = await Bun.file(
  new URL("pages/index.astro", import.meta.url),
).text();
const discordBotPage = await Bun.file(
  new URL("pages/league-of-legends-discord-bot.astro", import.meta.url),
).text();
const zoeComparePage = await Bun.file(
  new URL("pages/compare/zoe-alternative.astro", import.meta.url),
).text();
const footer = await Bun.file(
  new URL("components/layout/Footer.astro", import.meta.url),
).text();
const llmsTxt = await Bun.file(
  new URL("../public/llms.txt", import.meta.url),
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

  test("homepage surfaces global Riot region support cleanly", () => {
    expect(homepage).toContain(
      "EUW · EUNE · NA · KR · BR · LATAM · OCE · JP · SG",
    );
    expect(homepage).toContain("all 11 Riot regions");
  });

  test("footer links cleanly to the new landing pages", () => {
    expect(footer).toContain('href="/league-of-legends-discord-bot/"');
    expect(footer).toContain('href="/compare/zoe-alternative/"');
    expect(footer).toContain('href="/getting-started/"');
  });

  test("league-of-legends-discord-bot page covers core positioning, all 11 Riot regions, and FAQPage JSON-LD", () => {
    expect(discordBotPage).toContain("buildFaqPageSchema(faqs)");
    expect(discordBotPage).toContain("APP_LOGIN_URL");
    expect(discordBotPage).toContain("60-Second Teammate Discovery");
    expect(discordBotPage).toContain("Queue Filtering");
    expect(discordBotPage).toContain("Weekly Recaps");
    for (const region of [
      "EUW",
      "EUNE",
      "NA",
      "KR",
      "BR",
      "LAS",
      "LAN",
      "OCE",
      "JP",
      "SG",
      "RU",
    ]) {
      expect(discordBotPage).toContain(`code: "${region}"`);
    }
  });

  test("compare/zoe-alternative page provides factual comparison, responsive table, and FAQPage JSON-LD", () => {
    expect(zoeComparePage).toContain("buildFaqPageSchema(faqs)");
    expect(zoeComparePage).toContain("APP_LOGIN_URL");
    expect(zoeComparePage).toContain('role="region"');
    expect(zoeComparePage).toContain("container-type: inline-size");
    expect(zoeComparePage).toContain("Automatic Friend Discovery");
    expect(zoeComparePage).toContain("Queue Filters (Exclude ARAM)");
    expect(zoeComparePage).toContain("Riot Privacy Opt-Out");
    expect(zoeComparePage).toContain("Explore AI Q&A");
  });

  test("llms.txt indexes the new landing pages and global Riot regions", () => {
    expect(llmsTxt).toContain(
      "https://scout-for-lol.com/league-of-legends-discord-bot/",
    );
    expect(llmsTxt).toContain(
      "https://scout-for-lol.com/compare/zoe-alternative/",
    );
    expect(llmsTxt).toContain("all 11 Riot platform regions");
  });
});
