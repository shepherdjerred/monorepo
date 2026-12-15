import { readFile } from "node:fs/promises";
import { expect } from "vitest";
import { replacementPaths } from "#automation/subtitle-replacement/files.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";
import { MovieReplacementReceiptV2Schema } from "#shared/movie-editions/subtitle-replacement-v2.ts";
import { createMovieReplacementFixture } from "#testing/movie-workflow/subtitles/subtitle-replacement-fixture.ts";

export async function openApprovedReplacementFixture(
  edition: MovieEditionKey,
  bytes: Uint8Array,
  trackCloser: (close: () => Promise<void>) => void,
) {
  const f = await createMovieReplacementFixture(edition, bytes);
  trackCloser(f.close);
  const input = await f.approve();
  const row = await f.row();
  const paths = replacementPaths(f.source.files.context, row);
  const old = await readFile(paths.target);
  return { f, input, row, paths, old };
}

export async function applyReplacementAndParseReceipt<
  TInput,
  TRow extends { receipt: { evidence: unknown } | null },
>(f: {
  approve: () => Promise<TInput>;
  invoke: (
    action: "applySubtitleReplacement",
    input: TInput,
  ) => Promise<unknown>;
  row: () => Promise<TRow>;
}) {
  const input = await f.approve();
  expect(await f.invoke("applySubtitleReplacement", input)).toEqual({
    state: "applied",
  });
  const row = await f.row();
  const receipt = MovieReplacementReceiptV2Schema.parse(row.receipt?.evidence);
  return { input, row, receipt };
}

export async function assertReplacementAssetStateUnchanged(
  f: { db: PrismaClient; asset: { id: string } },
  captions: unknown,
) {
  expect(
    await f.db.subtitleAsset.findMany({
      where: { assetId: f.asset.id },
      orderBy: { id: "asc" },
    }),
  ).toEqual(captions);
  expect(
    await f.db.libraryAsset.findUniqueOrThrow({ where: { id: f.asset.id } }),
  ).toEqual(f.asset);
}
