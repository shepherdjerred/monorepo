import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { CredentialCipher } from "#application/security.ts";
import type { PlexServerAccess } from "#application/plex-access.ts";
import { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import type { Database } from "#infrastructure/database.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { createMediaOperator } from "#infrastructure/operator/service.ts";
import { refreshManagedStorage } from "#infrastructure/handoff/managed-storage.ts";
import { canonicalFixture } from "#integrations/legacy-observer/canonical-fixture.ts";
import { legacyObserver } from "#integrations/legacy-observer/runtime.ts";
import { MovieEditionContextV4Schema } from "#shared/movie-editions/lifecycle/public-v4.ts";
import { MovieRequestResultV4Schema } from "#shared/movie-editions/lifecycle/lifecycle-v4.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { createOperatorApp } from "./app.ts";

const subject = "system:serviceaccount:media:media-operator";
const base = "/api/v1/operator";
const bearer = { Authorization: "Bearer fixture-service-token" };
let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  cluster = await startMediaTestPostgres();
}, 60_000);
afterAll(async () => {
  await cluster?.close();
});

test("operator can activate with storage proof and queue an audited, idempotent request without a browser session", async () => {
  const db = cluster.database;
  const owner = await db.mediaUser.create({
    data: {
      plexAccountId: "fixture-owner",
      role: "owner",
      displayName: "Owner",
    },
  });
  const mediaItem = await db.mediaItem.create({
    data: { kind: "movie", tmdbId: 42, title: "Fixture movie" },
  });
  const cipher = new CredentialCipher(randomBytes(32).toString("base64"));
  await db.credential.create({
    data: {
      userId: owner.id,
      kind: "plex",
      ciphertext: cipher.encrypt(
        JSON.stringify({
          token: "plex",
          serverToken: "server",
          deviceState: "device",
        }),
        `plex:${owner.plexAccountId}`,
      ),
    },
  });
  const resolveServerAccess = vi.fn<() => Promise<PlexServerAccess>>(
    async () => ({
      accountId: owner.plexAccountId,
      serverMachineId: "test-server",
      serverToken: "server",
      permittedSectionIds: ["movie", "series"],
      permittedMediaKinds: ["movie", "series"],
      plexRestricted: false,
    }),
  );
  let requestsEnabled = false;
  const afterWrite = vi.fn(() => Promise.resolve());
  const app = createOperatorApp({
    review: async (token) =>
      token === "fixture-service-token" ? subject : null,
    requestsEnabled: async () => requestsEnabled,
    onError: vi.fn(),
    afterWrite,
    service: createMediaOperator(db, {
      ownerAccountId: owner.plexAccountId,
      cipher,
      plex: { resolveServerAccess, refresh: async () => "refreshed" },
      admin: new PrismaAdminApplication(db, cipher),
      media: new PrismaMediaApplication(db, {
        keepDays: 30,
        serverMachineId: "test-server",
        visibilitySections: { movie: "movie", series: "series" },
      }),
    }),
  });
  const write = (
    path: "/runtime" | "/requests" | "/movie-requests",
    key: string,
    body: object,
  ) =>
    app.request(base + path, {
      method: path === "/runtime" ? "PUT" : "POST",
      headers: {
        ...bearer,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

  expect(
    await app.request(base + "/runtime", {
      headers: { Cookie: "__Host-media-session=fixture" },
    }),
  ).toHaveProperty("status", 401);
  expect(
    await app.request(base + "/runtime", {
      headers: { Authorization: "Bearer rejected-token" },
    }),
  ).toHaveProperty("status", 401);
  expect(
    await app.request("/api/v1/admin/runtime", { headers: bearer }),
  ).toHaveProperty("status", 404);
  const lookup = await app.request(base + "/targets/movie/42", {
    headers: bearer,
  });
  expect(await lookup.json()).toMatchObject({ id: mediaItem.id });

  const activation = { mode: "active", expectedVersion: 0 };
  const setRuntime = () => write("/runtime", "activate-fixture", activation);
  expect(await setRuntime()).toHaveProperty("status", 409);
  await refreshManagedStorage(db, legacyObserver(canonicalFixture().request));
  const activated = await setRuntime();
  expect(await activated.json()).toMatchObject({
    mode: "active",
    version: 1,
  });
  const activationReplay = await setRuntime();
  expect(await activationReplay.json()).toMatchObject({
    mode: "active",
    version: 1,
  });
  expect(
    await db.applicationEvent.findMany({
      where: { kind: "operator_runtime_changed" },
    }),
  ).toMatchObject([
    { actorId: subject, payload: { delegatedOwnerId: owner.id, version: 1 } },
  ]);

  const request = {
    mediaId: mediaItem.id,
    keepingPolicy: "temporary",
    subtitleLanguages: ["en"],
  };
  expect(await write("/requests", "movie-fixture", request)).toHaveProperty(
    "status",
    503,
  );
  requestsEnabled = true;
  expect(
    await write("/requests", "movie-fixture", {
      ...request,
      requesterUserId: crypto.randomUUID(),
    }),
  ).toHaveProperty("status", 400);
  const response = await write("/requests", "movie-fixture", request);
  expect(response.status).toBe(202);
  const result: unknown = await response.json();
  const requestReplay = await write("/requests", "movie-fixture", request);
  expect(await requestReplay.json()).toEqual(result);
  expect(resolveServerAccess).toHaveBeenCalledOnce();
  expect(
    await db.mediaRequest.count({
      where: { userId: owner.id, mediaId: mediaItem.id },
    }),
  ).toBe(1);
  expect(
    await db.applicationEvent.findMany({ where: { kind: "request_created" } }),
  ).toMatchObject([
    { payload: { operatorSubject: subject, requesterUserId: owner.id } },
  ]);
  await verifyOperatorMovieRequest({ db, ownerId: owner.id, app, write });
  expect(await db.mediaSession.count()).toBe(0);
  expect(afterWrite).toHaveBeenCalled();
});

async function verifyOperatorMovieRequest(input: {
  db: Database;
  ownerId: string;
  app: ReturnType<typeof createOperatorApp>;
  write: (
    path: "/runtime" | "/requests" | "/movie-requests",
    key: string,
    body: object,
  ) => Response | Promise<Response>;
}) {
  const { db, ownerId, app, write } = input;
  const profile = await db.qualityProfile.create({
    data: {
      name: "Fixture movie profile",
      rules: {
        qualities: ["2160p"],
        rejectedCodecs: [],
        requiredAudioLanguages: [],
        minimumBytes: 1_000_000,
        maximumBytes: 100_000_000_000,
        tagScores: {},
        cutoffQuality: "2160p",
        cutoffScore: 100,
        minimumScore: 0,
      },
    },
  });
  await db.qualityProfileDefault.create({
    data: { kind: "movie", profileId: profile.id },
  });
  const chosenMovie = await db.mediaItem.create({
    data: { kind: "movie", tmdbId: 4977, title: "Paprika" },
  });
  const contextRes = await app.request(
    `${base}/movies/${chosenMovie.id}/edition-context`,
    { headers: bearer },
  );
  expect(contextRes.status).toBe(200);
  const editionContext = MovieEditionContextV4Schema.parse(
    await contextRes.json(),
  );
  const defaultOption = editionContext.options.find(
    (option) => option.edition === "default",
  );
  if (defaultOption === undefined)
    throw new Error("Missing default edition option");
  const movieRequestBody = {
    schemaVersion: 4,
    mediaId: chosenMovie.id,
    expected: {
      mediaVersion: editionContext.mediaVersion,
      targetVersion: defaultOption.targetVersion,
      definition: defaultOption.storedDefinition,
      request: null,
    },
    selection: {
      edition: "default",
      definitionVersion: 0,
      definitionDigest: defaultOption.definitionDigest,
      registryVersion: 1,
    },
    options: {
      keepingPolicy: "temporary",
      subtitleLanguages: ["en"],
    },
  };
  const movieRes = await write(
    "/movie-requests",
    "movie-v4-fixture",
    movieRequestBody,
  );
  expect(movieRes.status).toBe(202);
  const movieResult = MovieRequestResultV4Schema.parse(await movieRes.json());
  expect(movieResult.state).toBe("queued");
  expect(movieResult.operationId).not.toBeNull();
  const movieReplay = await write(
    "/movie-requests",
    "movie-v4-fixture",
    movieRequestBody,
  );
  expect(await movieReplay.json()).toEqual(movieResult);
  expect(
    await db.mediaRequest.findUniqueOrThrow({
      where: {
        userId_mediaId_edition: {
          userId: ownerId,
          mediaId: chosenMovie.id,
          edition: "default",
        },
      },
    }),
  ).toMatchObject({
    active: true,
    movieEditionChoiceId: movieResult.choiceId,
  });
  expect(
    await db.applicationEvent.findMany({
      where: {
        kind: "operator_movie_request_created",
        mediaId: chosenMovie.id,
      },
    }),
  ).toMatchObject([
    {
      actorId: subject,
      payload: {
        delegatedOwnerId: ownerId,
        choiceId: movieResult.choiceId,
      },
    },
  ]);
}
