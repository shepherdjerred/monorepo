import { EmbedBuilder, type APIEmbed, type JSONEncodable } from "discord.js";
import { describe, expect, test } from "vitest";
import type { FeatureTip } from "#src/tips/tip-catalog.ts";
import { withFeatureTip } from "#src/tips/tip-render.ts";

function footerTextOf(
  embed: APIEmbed | JSONEncodable<APIEmbed> | undefined,
): string | undefined {
  if (embed === undefined) return undefined;
  return ("toJSON" in embed ? embed.toJSON() : embed).footer?.text;
}

const TIP: FeatureTip = {
  key: "competitions",
  flags: [],
  text: "Tip: run a competition.",
};

describe("withFeatureTip", () => {
  test("decorates the last embed and leaves the rest alone", () => {
    const message = {
      content: "hello",
      embeds: [
        new EmbedBuilder().setTitle("first"),
        new EmbedBuilder().setTitle("last"),
      ],
    };
    const decorated = withFeatureTip(message, TIP);
    const embeds = decorated.embeds ?? [];
    expect(embeds).toHaveLength(2);
    expect(footerTextOf(embeds[0])).toBeUndefined();
    expect(footerTextOf(embeds[1])).toBe(TIP.text);
    expect(decorated.content).toBe("hello");
  });

  test("never mutates the original embed", () => {
    // One built embed is delivered to every subscribed guild, so an in-place
    // write would leak one guild's tip into the next guild's copy.
    const original = new EmbedBuilder().setTitle("Match report");
    const decorated = withFeatureTip({ embeds: [original] }, TIP);
    expect(original.toJSON().footer).toBeUndefined();
    expect(footerTextOf(decorated.embeds?.[0])).toBe(TIP.text);
  });

  test("leaves a plain-text message untouched", () => {
    const message = { content: "just text" };
    expect(withFeatureTip(message, TIP)).toBe(message);
  });

  test("leaves a message whose only embed has a footer untouched", () => {
    const message = {
      embeds: [new EmbedBuilder().setFooter({ text: "Series 4" })],
    };
    expect(withFeatureTip(message, TIP)).toBe(message);
  });

  test("refuses a tip longer than Discord's footer limit", () => {
    const long = { ...TIP, text: "x".repeat(2049) };
    const message = { embeds: [new EmbedBuilder().setTitle("t")] };
    expect(withFeatureTip(message, long)).toBe(message);
  });
});
