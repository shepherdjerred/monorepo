import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { putS3Object } from "#shared/infra/s3.ts";
import { fetcherActivities } from "./fetcher.ts";

vi.mock("#shared/infra/s3.ts", () => ({ putS3Object: vi.fn() }));

const documentName =
  "projects/sc-site-a8f24/databases/(default)/documents/content-location/lol-content-location";
const documentUrl = `https://firestore.googleapis.com/v1/${documentName}`;
const readTime = "2026-10-08T00:00:00Z";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.mocked(putS3Object).mockReset();
  vi.mocked(putS3Object).mockResolvedValue();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const timestamp = 1_771_681_507_372;
const validManifest = {
  timeStamp: timestamp,
  patch: {
    patchVal: "26.04",
    releaseDate: timestamp,
    patchUrl: "https://example.com/",
  },
  config: { game: "lol", tcoaching: "", "": "" },
  videos: [
    {
      role: "all",
      title: "Video",
      desc: "",
      rDate: timestamp,
      durSec: 1,
      uuid: "video-1",
      tId: 0,
      tSS: "",
      cSS: "",
    },
  ],
  commentaries: [
    {
      role: "mid",
      rDate: timestamp,
      durSec: 1,
      uuid: "commentary-1",
      tId: 0,
      tSS: "",
      staff: "Coach",
      matchLink: "",
      yourChampion: "",
      theirChampion: "",
      k: 0,
      d: 0,
      a: 0,
      gameTime: "",
      carry: "Light",
      type: "Smurf",
      rune1: "",
      rune2: "",
      rune3: "",
      item1: "",
      item2: "",
      item3: "",
    },
  ],
  staff: [],
  courses: [
    {
      title: "Course",
      uuid: "course-1",
      desc: "",
      rDate: timestamp,
      role: "all",
      courseImage: "",
      courseImage2: "",
      courseImage3: "",
      tags: [],
      recommended: false,
    },
  ],
  thisWeekData: [],
  carousel: [],
  tagInfo: [],
  videosToCourses: {},
};

function stubUploadConfig(): void {
  vi.stubEnv("S3_BUCKET_NAME", "better-skill-capped");
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test-key");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test-secret");
  vi.stubEnv("S3_ENDPOINT", "https://example.com/");
}

describe("manifest lookup through the public Firestore REST API", () => {
  test("decodes a Firestore document and requests the existing manifest path", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        name: documentName,
        fields: { dumpUrl: { stringValue: "manifest-fixture.json" } },
        createTime: readTime,
        updateTime: readTime,
      }),
    );

    await expect(fetcherActivities.getFirestoreManifestUrl()).resolves.toBe(
      "manifest-fixture.json",
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      documentUrl,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  test("rejects a missing manifest document", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: 404, status: "NOT_FOUND", message: "Missing" } },
        { status: 404 },
      ),
    );

    await expect(fetcherActivities.getFirestoreManifestUrl()).rejects.toThrow(
      "404 (NOT_FOUND: Missing)",
    );
  });

  test("rejects a manifest field with the wrong Firestore type", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        name: documentName,
        fields: { dumpUrl: { integerValue: "42" } },
        createTime: readTime,
        updateTime: readTime,
      }),
    );

    await expect(
      fetcherActivities.getFirestoreManifestUrl(),
    ).rejects.toMatchObject({ name: "ZodError" });
  });

  test("preserves an upstream permission failure", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        {
          error: { code: 403, status: "PERMISSION_DENIED", message: "Denied" },
        },
        { status: 403 },
      ),
    );

    await expect(fetcherActivities.getFirestoreManifestUrl()).rejects.toThrow(
      "403 (PERMISSION_DENIED: Denied)",
    );
  });
});

describe("manifest publication", () => {
  test("publishes a manifest accepted by the site schema", async () => {
    stubUploadConfig();
    fetchMock.mockResolvedValue(Response.json(validManifest));

    const result = await fetcherActivities.fetchAndUploadManifest(
      "https://example.com/",
    );

    expect(putS3Object).toHaveBeenCalledOnce();
    expect(putS3Object).toHaveBeenCalledWith(
      expect.objectContaining({
        bucket: "better-skill-capped",
        key: "data/manifest.json",
        contentType: "application/json",
      }),
      JSON.stringify(validManifest),
    );
    expect(result.sizeBytes).toBeGreaterThan(0);
  });

  test("keeps the previous object when upstream data cannot render", async () => {
    stubUploadConfig();
    fetchMock.mockResolvedValue(
      Response.json({ ...validManifest, commentaries: [] }),
    );

    await expect(
      fetcherActivities.fetchAndUploadManifest("https://example.com/"),
    ).rejects.toMatchObject({ name: "ZodError" });
    expect(putS3Object).not.toHaveBeenCalled();
  });
});
