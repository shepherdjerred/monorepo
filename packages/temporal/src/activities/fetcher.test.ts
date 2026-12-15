import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fetcherActivities } from "./fetcher.ts";

const documentName =
  "projects/sc-site-a8f24/databases/(default)/documents/content-location/lol-content-location";
const documentUrl = `https://firestore.googleapis.com/v1/${documentName}`;
const readTime = "2026-10-08T00:00:00Z";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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
    expect(fetchMock).toHaveBeenCalledWith(documentUrl);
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
