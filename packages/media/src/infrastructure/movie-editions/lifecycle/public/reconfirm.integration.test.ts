import { expect, test } from "vitest";
import { z } from "zod";
import { grantTestRequesterAccess } from "#testing/authority.ts";
import { createPublishedMovieFixture } from "#testing/movie-workflow/upgrade-fixture.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { readMovieChoice } from "#infrastructure/movie-editions/authority.ts";
import { chooseTestMovieEdition } from "#infrastructure/movie-editions/test-support.ts";

test("only the same owner can reconfirm a missing account ID without replacing a playable file or renewing their request", async () => {
  const f = await createPublishedMovieFixture(
    "default",
    await movieVideoFixture(),
  );
  try {
    const db = f.source.db;
    const access = { serverMachineId: "fixture-server", movieSectionId: "1" };
    const app = new PrismaMediaApplication(db, { keepDays: 7, ...access });
    const owner = await db.mediaUser.findFirstOrThrow({
      where: { role: "owner" },
    });
    const where = { userId: owner.id };
    await grantTestRequesterAccess(db, owner.id, access.serverMachineId);
    const map = (
      serverAccountId: string | null,
      homeUserId: string | null = null,
    ) =>
      db.plexIdentityMapping.update({
        where,
        data: { serverAccountId, homeUserId },
      });
    await map(null);
    const { result } = await chooseTestMovieEdition(db, {
      actor: owner,
      mediaId: f.scope.mediaId,
      access,
      keepingPolicy: "keep",
      subtitleLanguages: ["en"],
    });
    const request = () =>
      db.mediaRequest.findUniqueOrThrow({ where: { id: result.requestId } });
    const choose = () =>
      readMovieChoice(db, { requestId: result.requestId, access });
    const view = () => app.getMovieTargetContextV4(owner, f.scope, true, true);
    const prior = await request();
    const attempts = await db.acquisitionAttempt.findMany();
    await map("server-account", "different-home");
    expect(await view()).not.toHaveProperty("reconfirmation");
    await map("server-account");
    expect(await choose()).toMatchObject({ status: "protected" });
    const review = await view();
    expect(review).toMatchObject({
      playback: { playable: true },
      currentAsset: { id: f.asset.id },
      allowedActions: expect.arrayContaining(["reconfirm"]),
    });
    if (review.access !== "detail") throw new Error("Missing owner detail");
    const key = crypto.randomUUID();
    const execute = () =>
      app.executeMovieLifecycleV4(owner, key, {
        schemaVersion: 4,
        scope: f.scope,
        expected: review.expected,
        command: {
          action: "reconfirm",
          confirmation: z.string().parse(review.reconfirmation),
        },
      });
    await map("other-account");
    await expect(execute()).rejects.toThrow();
    expect(await request()).toEqual(prior);
    await map("server-account");
    const acknowledged = await execute();
    expect(acknowledged.result.status).toBe("completed");
    expect(await execute()).toEqual(acknowledged);
    const current = await request();
    expect(current).toMatchObject({
      movieEditionChoiceRevision: prior.movieEditionChoiceRevision + 1,
      keepingPolicy: prior.keepingPolicy,
      subtitleLanguages: prior.subtitleLanguages,
      interestRevision: prior.interestRevision,
      interestRenewedAt: prior.interestRenewedAt,
    });
    expect(
      await db.movieEditionChoice.count({ where: { requestId: prior.id } }),
    ).toBe(2);
    expect(await db.acquisitionAttempt.findMany()).toEqual(attempts);
    expect(await choose()).toMatchObject({ status: "authorized" });
    await map("other-account");
    expect(await choose()).toMatchObject({ status: "protected" });
    expect(await view()).not.toHaveProperty("reconfirmation");
  } finally {
    await f.close();
  }
});
