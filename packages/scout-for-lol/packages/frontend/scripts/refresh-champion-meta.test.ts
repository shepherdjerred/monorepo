import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import fixture from "#src/lib/champion-meta/__fixtures__/champion-meta.fixture.json";
import { BASE_MANIFEST } from "#src/lib/champion-meta/__fixtures__/manifest-base.ts";
import { parseSnapshotV2 } from "#src/lib/champion-meta/snapshot-v2-files.ts";
import { readSnapshotDirectory } from "#src/lib/champion-meta/snapshot-v2-fs.ts";
import { EMPTY_CHAMPION_META_SNAPSHOT } from "#src/lib/champion-meta/snapshot.ts";

const run = promisify(execFile);
const cwd = path.join(import.meta.dirname, "..");

test("uses the split snapshot for the deployed worker command and supports a standalone export", async () => {
  const ahri = fixture.champions.find((champion) => champion.slug === "ahri");
  if (ahri === undefined) throw new Error("Missing Ahri fixture");

  const directory = await mkdtemp(path.join(tmpdir(), "scout-meta-refresh-"));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      switch (new URL(request.url).pathname) {
        case "/api/meta/v1/manifest":
          return Response.json({
            ...BASE_MANIFEST,
            caveats: [],
            champions: [{ id: ahri.id, name: ahri.name }],
          });
        case "/api/meta/v1/champions/103":
          return Response.json({
            schemaVersion: 1,
            buildId: BASE_MANIFEST.buildId,
            championId: ahri.id,
            championName: ahri.name,
            slices: ahri.slices,
          });
        case "/api/meta/v1/matchups/103":
          return Response.json(
            { error: { code: "matchup_not_found" } },
            { status: 404 },
          );
        default:
          return new Response(null, { status: 404 });
      }
    },
  });

  try {
    const legacyPath = path.join(directory, "champion-meta.snapshot.json");
    const snapshotDir = path.join(directory, "champion-meta");
    const placeholder = JSON.stringify(EMPTY_CHAMPION_META_SNAPSHOT);
    await Bun.write(legacyPath, placeholder);
    const command = [
      "run",
      "refresh-champion-meta",
      "--origin",
      server.url.href,
    ];

    await run(
      "bun",
      [...command, "--output", legacyPath, "--snapshot-dir", snapshotDir],
      { cwd },
    );

    expect(await Bun.file(legacyPath).text()).toBe(placeholder);
    const split = parseSnapshotV2(await readSnapshotDirectory(snapshotDir));
    expect(split.index.source?.buildId).toBe(BASE_MANIFEST.buildId);
    expect(split.index.champions.map(({ slug }) => slug)).toEqual(["ahri"]);
    expect([...split.champions.keys()]).toEqual(["champions/ahri.json"]);

    const exportPath = path.join(directory, "export.json");
    await run("bun", [...command, "--output", exportPath], { cwd });
    expect(await Bun.file(exportPath).json()).toMatchObject({
      source: { buildId: BASE_MANIFEST.buildId },
      champions: [{ slug: "ahri" }],
    });
  } finally {
    await server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});
