import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  InboundSchema,
  type Inbound,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { MediaReceiptLookupSchema } from "@shepherdjerred/ops-model/support/media.ts";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { Database } from "#infrastructure/database.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import {
  createMediaIssue,
  getMediaIssue,
  listMediaIssues,
  updateMediaIssue,
} from "./service.ts";
import { createMediaSupportAdapter } from "./support-adapter.ts";
import { createMediaSupportReporter } from "./support-reporter.ts";

let pg: Awaited<ReturnType<typeof startMediaTestPostgres>>;
let db: Database;

let owner: MediaActor;
let memberA: MediaActor;
let memberB: MediaActor;
let movieId: string;

test("captures private Support diagnostics and replays an unchanged payload after an ambiguous response", async () => {
  const legacyCount = await db.mediaIssue.count();
  const sent: Inbound[] = [];
  const lookups: z.output<typeof MediaReceiptLookupSchema>[] = [];
  let receiptAvailable = false;
  let caseDeleted = false;
  const adapter = createMediaSupportAdapter({
    url: "http://support.example",
    token: "local-test-token",
    environment: "beta",
    async fetch(input, init) {
      const request = new Request(input, init);
      if (request.method === "GET") {
        const url = new URL(request.url);
        if (url.pathname.endsWith("/adapters.mediaReceipt")) {
          const batch = z
            .record(z.string(), MediaReceiptLookupSchema)
            .parse(JSON.parse(url.searchParams.get("input") ?? "{}"));
          lookups.push(...Object.values(batch));
          return Response.json([
            {
              result: {
                data:
                  receiptAvailable && !caseDeleted ? { id: "SUP-41" } : null,
              },
            },
          ]);
        }
        return caseDeleted
          ? Response.json(
              [
                {
                  error: {
                    code: -32_004,
                    message: "Not found",
                    data: { code: "NOT_FOUND" },
                  },
                },
              ],
              { status: 404 },
            )
          : Response.json([
              {
                result: {
                  data: {
                    id: "SUP-41",
                    title: "Quality · Dune: Part Two",
                    state: "investigating",
                    createdAt: "2026-12-28T02:00:00.000Z",
                    updatedAt: "2026-12-28T02:00:00.000Z",
                    messages: [],
                  },
                },
              },
            ]);
      }
      const body: unknown = await request.json();
      const batch = Object.values(
        z.record(z.string(), InboundSchema).parse(body),
      );
      sent.push(...batch);
      if (sent.length === 1) throw new Error("Response was lost");
      return Response.json(
        batch.map(() => ({
          result: { data: { id: "SUP-41", revision: 1 } },
        })),
      );
    },
  });
  const reporter = createMediaSupportReporter(
    db,
    adapter,
    "https://media.example.test",
  );
  const report = {
    actor: memberA,
    mediaId: movieId,
    requestId: "test-report",
    request: { category: "quality", description: "Dark scenes are pixelated." },
  } as const;
  await expect(
    reporter.report({ ...report, mediaId: crypto.randomUUID() }),
  ).rejects.toMatchObject({
    status: 404,
  });
  expect(sent).toEqual([]);
  await expect(reporter.report(report)).rejects.toMatchObject({ status: 503 });
  const record = await db.mediaSupportReport.findUniqueOrThrow({
    where: {
      requesterId_requestId: {
        requesterId: memberA.id,
        requestId: report.requestId,
      },
    },
  });
  await expect(reporter.diagnostics(memberA, record.id)).rejects.toMatchObject({
    status: 403,
  });
  expect(lookups).toEqual([]);
  expect(record.payload).not.toHaveProperty("body");
  await expect(reporter.diagnostics(owner, record.id)).rejects.toMatchObject({
    status: 404,
  });
  receiptAvailable = true;
  await expect(reporter.diagnostics(owner, record.id)).resolves.toMatchObject({
    target: { mediaId: movieId, title: "Dune: Part Two" },
  });
  expect(lookups).toEqual(
    Array.from({ length: 2 }, () => ({
      environment: "beta",
      requesterId: memberA.id,
      requestId: report.requestId,
    })),
  );
  expect(sent).toHaveLength(1);
  await Promise.all([
    expect(
      reporter.report({
        ...report,
        actor: { ...memberA, displayName: "Renamed reporter" },
      }),
    ).resolves.toEqual({ id: "SUP-41", revision: 1 }),
    expect(reporter.report(report)).resolves.toEqual({
      id: "SUP-41",
      revision: 1,
    }),
  ]);
  await expect(
    reporter.report({
      ...report,
      request: { ...report.request, description: "Different report" },
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(sent).toEqual([
    expect.objectContaining({
      title: "Quality · Dune: Part Two",
      context: {
        mediaId: movieId,
        title: "Dune: Part Two",
        category: "Quality",
        diagnosticRef: `https://media.example.test/api/v1/admin/support/diagnostics/${record.id}`,
      },
      requesterId: memberA.id,
      body: report.request.description,
    }),
    sent[0],
    sent[0],
  ]);
  expect(
    await db.mediaSupportReport.count({ where: { requesterId: memberA.id } }),
  ).toBe(1);
  await expect(reporter.diagnostics(owner, record.id)).resolves.toMatchObject({
    target: { mediaId: movieId, title: "Dune: Part Two" },
  });
  caseDeleted = true;
  await expect(reporter.diagnostics(owner, record.id)).rejects.toMatchObject({
    status: 404,
  });
  expect(await db.mediaIssue.count()).toBe(legacyCount);
});

beforeAll(async () => {
  pg = await startMediaTestPostgres();
  db = pg.database;

  const [ownerRow, memberARow, memberBRow] = await Promise.all([
    db.mediaUser.create({
      data: {
        plexAccountId: "plex-owner-issues",
        displayName: "Robin Owner",
        role: "owner",
      },
    }),
    db.mediaUser.create({
      data: {
        plexAccountId: "plex-member-a-issues",
        displayName: "Mei Member",
        role: "member",
      },
    }),
    db.mediaUser.create({
      data: {
        plexAccountId: "plex-member-b-issues",
        displayName: "Sam Member",
        role: "member",
      },
    }),
  ]);

  owner = {
    id: ownerRow.id,
    plexAccountId: ownerRow.plexAccountId,
    displayName: ownerRow.displayName,
    role: "owner",
    restricted: false,
    version: ownerRow.version,
  };
  memberA = {
    id: memberARow.id,
    plexAccountId: memberARow.plexAccountId,
    displayName: memberARow.displayName,
    role: "member",
    restricted: false,
    version: memberARow.version,
  };
  memberB = {
    id: memberBRow.id,
    plexAccountId: memberBRow.plexAccountId,
    displayName: memberBRow.displayName,
    role: "member",
    restricted: false,
    version: memberBRow.version,
  };

  const profile = await db.qualityProfile.create({
    data: { name: "HD-2160p Remux", rules: { cutoff: "Remux-2160p" } },
  });

  const movie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: "Dune: Part Two",
      year: 2024,
      tmdbId: 693_134,
      availability: "available",
    },
  });
  movieId = movie.id;

  await db.mediaIntent.create({
    data: {
      mediaId: movie.id,
      edition: "default",
      variant: "IMAX",
      plexEditionLabel: "IMAX",
      upgradeLocked: true,
      availability: "available",
      profileId: profile.id,
    },
  });

  const torrent = await db.torrent.create({
    data: {
      infoHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      providerId: "privatehd",
      owned: true,
      seedingPolicy: { kind: "minimum" },
      state: "seeding",
      observedAt: new Date("2026-12-20T00:00:00.000Z"),
      observation: {
        progress: 1,
        seeders: 42,
        apiToken: "should-be-redacted",
      },
    },
  });

  const asset = await db.libraryAsset.create({
    data: {
      path: "/media/movies/Dune Part Two (2024) {edition-IMAX}/Dune.mkv",
      sizeBytes: 64_424_509_440n,
      properties: {
        videoCodec: "hevc",
        audioCodec: "truehd",
        secretKey: "never-leak-this",
      },
      variant: "IMAX",
      plexEditionLabel: "IMAX",
      upgradeLocked: true,
      owned: true,
      state: "published",
      torrentId: torrent.id,
      plexPublishedAt: new Date("2026-12-20T01:00:00.000Z"),
    },
  });

  await db.assetCoverage.create({
    data: {
      assetId: asset.id,
      mediaId: movie.id,
      edition: "default",
      current: true,
    },
  });

  await db.subtitleAsset.create({
    data: {
      assetId: asset.id,
      language: "en",
      providerId: "opensubtitles",
      provenance: { source: "api" },
      matchingEvidence: { score: 0.99 },
      content: Buffer.from("1\n00:00:01,000 --> 00:00:02,000\nHello\n"),
      path: "/media/movies/Dune Part Two (2024) {edition-IMAX}/Dune.en.srt",
      state: "installed",
      qualityStatus: "unverified",
      storageKind: "sidecar",
      codec: "subrip",
    },
  });

  const release = await db.releaseCandidate.create({
    data: {
      providerId: "privatehd",
      providerReleaseId: "phd-9001",
      title: "Dune.Part.Two.2024.IMAX.2160p.Remux-FraMeSToR",
      attributes: { resolution: "2160p" },
      evaluation: { accepted: true },
      encryptedSource: "SUPER-SECRET-CIPHERTEXT",
      mediaIds: [movie.id],
    },
  });

  const op = await db.operation.create({
    data: {
      kind: "reconcile_media",
      targetId: movie.id,
      payload: { mediaId: movie.id },
      status: "completed",
      result: { imported: true, authToken: "top-secret" },
    },
  });

  await db.acquisitionAttempt.create({
    data: {
      releaseId: release.id,
      mediaIds: [movie.id],
      generations: { [movie.id]: 1 },
      state: "imported",
      torrentId: torrent.id,
      operationId: op.id,
      variant: "IMAX",
    },
  });

  await db.plexBinding.create({
    data: {
      mediaId: movie.id,
      assetId: asset.id,
      serverMachineId: "server-1",
      sectionKey: "1",
      ratingKey: "55123",
      partKey: "/library/parts/900/file.mkv",
      filePath: asset.path,
    },
  });
}, 60_000);

afterAll(async () => {
  await pg.close();
});

describe("infrastructure/issues PostgreSQL integration", () => {
  test("creates issue atomically with sanitized transactional snapshot, initial audit event, and ApplicationEvent", async () => {
    const created = await createMediaIssue(db, {
      actor: memberA,
      mediaId: movieId,
      request: {
        category: "subtitles",
        description: "English subtitles drift out of sync in the second half.",
      },
    });

    expect(created.state).toBe("open");
    expect(created.category).toBe("subtitles");
    expect(created.eventCount).toBe(1);
    expect(created.reporter).toEqual({
      id: memberA.id,
      displayName: memberA.displayName,
    });

    // Owner sees full diagnostic snapshot; secrets are redacted and no raw bytes/ciphertext leak.
    const ownerDetail = await getMediaIssue(db, {
      actor: owner,
      issueId: created.id,
    });
    expect(ownerDetail.events).toHaveLength(1);
    expect(ownerDetail.events[0]?.kind).toBe("created");
    expect(ownerDetail.snapshot).not.toBeNull();
    const snapshot = ownerDetail.snapshot;
    expect(snapshot?.target.title).toBe("Dune: Part Two");
    expect(snapshot?.intent?.variant).toBe("IMAX");
    expect(snapshot?.intent?.upgradeLocked).toBe(true);
    expect(snapshot?.intent?.profileName).toBe("HD-2160p Remux");
    expect(snapshot?.assets).toHaveLength(1);
    expect(snapshot?.assets[0]?.sizeBytes).toBe(64_424_509_440);
    expect(snapshot?.subtitles).toHaveLength(1);
    expect(snapshot?.attempts).toHaveLength(1);
    expect(snapshot?.plexBindings).toHaveLength(1);
    expect(snapshot?.recentOperations).toHaveLength(1);

    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("never-leak-this");
    expect(serialized).not.toContain("should-be-redacted");
    expect(serialized).not.toContain("top-secret");
    expect(serialized).not.toContain("SUPER-SECRET-CIPHERTEXT");
    expect(serialized).toContain("[redacted]");

    // Reporter sees issue + timeline events, but snapshot is null.
    const reporterDetail = await getMediaIssue(db, {
      actor: memberA,
      issueId: created.id,
    });
    expect(reporterDetail.snapshot).toBeNull();
    expect(reporterDetail.events).toHaveLength(1);

    // Other member is denied with 403.
    await expect(
      getMediaIssue(db, { actor: memberB, issueId: created.id }),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });

    // ApplicationEvent was emitted atomically.
    const appEvents = await db.applicationEvent.findMany({
      where: { mediaId: movieId, kind: "issue_reported" },
    });
    expect(appEvents.length).toBeGreaterThanOrEqual(1);
  });

  test("enforces formal state machine transitions, append-only audit trail, and member vs owner authorization", async () => {
    const issue = await createMediaIssue(db, {
      actor: memberA,
      mediaId: movieId,
      request: {
        category: "audio_video_desync",
        description: "Audio drops out during the battle scene around 01:12:00.",
      },
    });

    // Member cannot list scope=all
    await expect(
      listMediaIssues(db, { actor: memberA, query: { scope: "all" } }),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });

    // Member B sees none of Member A's issues
    const memberBList = await listMediaIssues(db, {
      actor: memberB,
      query: {},
    });
    expect(memberBList.items.map((item) => item.id)).not.toContain(issue.id);

    // Member A cannot resolve their own issue
    await expect(
      updateMediaIssue(db, {
        actor: memberA,
        issueId: issue.id,
        request: { state: "resolved" },
      }),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });

    // Owner transitions: open -> acknowledged -> triaging -> resolved
    const ack = await updateMediaIssue(db, {
      actor: owner,
      issueId: issue.id,
      request: { state: "acknowledged", note: "Looking into it now." },
    });
    expect(ack.state).toBe("acknowledged");
    expect(ack.ownerNote).toBe("Looking into it now.");
    expect(ack.resolvedAt).toBeNull();

    // Self-transition is rejected with 409
    await expect(
      updateMediaIssue(db, {
        actor: owner,
        issueId: issue.id,
        request: { state: "acknowledged" },
      }),
    ).rejects.toBeInstanceOf(MediaError);
    await expect(
      updateMediaIssue(db, {
        actor: owner,
        issueId: issue.id,
        request: { state: "acknowledged" },
      }),
    ).rejects.toMatchObject({ status: 409, code: "invalid_issue_transition" });

    const triaging = await updateMediaIssue(db, {
      actor: owner,
      issueId: issue.id,
      request: { state: "triaging" },
    });
    expect(triaging.state).toBe("triaging");

    const resolved = await updateMediaIssue(db, {
      actor: owner,
      issueId: issue.id,
      request: {
        state: "resolved",
        resolutionSummary: "Replaced with clean FraMeSToR TrueHD Remux.",
      },
    });
    expect(resolved.state).toBe("resolved");
    expect(resolved.resolvedAt).not.toBeNull();
    expect(resolved.resolutionSummary).toBe(
      "Replaced with clean FraMeSToR TrueHD Remux.",
    );

    // Resolved cannot transition directly to triaging (must reopen to open first)
    await expect(
      updateMediaIssue(db, {
        actor: owner,
        issueId: issue.id,
        request: { state: "triaging" },
      }),
    ).rejects.toMatchObject({ status: 409, code: "invalid_issue_transition" });

    // Reporter can reopen their own resolved issue with a follow-up note
    const reopened = await updateMediaIssue(db, {
      actor: memberA,
      issueId: issue.id,
      request: {
        state: "open",
        note: "Still seeing a slight glitch at 01:14:00.",
      },
    });
    expect(reopened.state).toBe("open");
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.events.map((event) => event.kind)).toEqual([
      "created",
      "state_changed",
      "state_changed",
      "state_changed",
      "state_changed",
    ]);
    expect(reopened.events.map((event) => event.toState)).toEqual([
      "open",
      "acknowledged",
      "triaging",
      "resolved",
      "open",
    ]);

    const lifecycleEvents = await db.applicationEvent.findMany({
      where: {
        mediaId: movieId,
        kind: { in: ["issue_updated", "issue_resolved"] },
      },
    });
    expect(lifecycleEvents.some((e) => e.kind === "issue_resolved")).toBe(true);
    expect(lifecycleEvents.some((e) => e.kind === "issue_updated")).toBe(true);
  });
});
