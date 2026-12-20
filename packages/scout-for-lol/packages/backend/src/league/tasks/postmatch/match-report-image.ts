import { z } from "zod";
import {
  type ArenaMatch,
  type ClassicMatch,
  type CompletedMatch,
  type RiotMatchId,
  isClassicQueueType,
} from "@scout-for-lol/data/index.ts";
import { AttachmentBuilder, EmbedBuilder } from "discord.js";
import {
  arenaMatchToSvg,
  classicMatchToSvg,
  matchToSvg,
  svgToPng,
} from "@scout-for-lol/report";
import configuration from "#src/configuration.ts";

/** The attachment name the report image travels under. */
export function reportImageAttachmentName(matchId: RiotMatchId): string {
  return `${matchId}.png`;
}

/**
 * The message furniture for one report image: the attachment and the embed
 * that displays it.
 *
 * Both on-demand renders and existing render receipts use the same attachment
 * name and embed in Discord.
 */
export function attachReportImage(
  image: Uint8Array,
  matchId: RiotMatchId,
): [AttachmentBuilder, EmbedBuilder] {
  const attachmentName = reportImageAttachmentName(matchId);
  const attachment = new AttachmentBuilder(Buffer.from(image)).setName(
    attachmentName,
  );
  const embed = new EmbedBuilder({
    image: { url: `attachment://${attachmentName}` },
  });
  return [attachment, embed];
}

/**
 * Create an image attachment for a Discord message, reusing prepared bytes
 * when available.
 */
export async function createMatchImage(
  matchToRender: CompletedMatch | ArenaMatch | ClassicMatch,
  matchId: RiotMatchId,
  prerenderedImage: Uint8Array | undefined,
  abortSignal?: AbortSignal,
): Promise<[AttachmentBuilder, EmbedBuilder]> {
  abortSignal?.throwIfAborted();
  if (prerenderedImage !== undefined) {
    return attachReportImage(prerenderedImage, matchId);
  }
  let svgData: string;
  if (matchToRender.queueType === "arena") {
    svgData = await arenaMatchToSvg(matchToRender, abortSignal);
  } else if ("mapName" in matchToRender) {
    if (!isClassicQueueType(matchToRender.queueType)) {
      throw new Error("Classic report model has a non-Classic queue type");
    }
    svgData = await classicMatchToSvg(matchToRender, abortSignal);
  } else {
    svgData = await matchToSvg(
      matchToRender,
      {
        // Keep the new ranked banner/square designs local-only until the
        // redesign is promoted.
        enableRankedDesigns: configuration.environment === "dev",
      },
      abortSignal,
    );
  }
  const image = z
    .instanceof(Uint8Array)
    .parse(await svgToPng(svgData, undefined, abortSignal));
  return attachReportImage(image, matchId);
}
