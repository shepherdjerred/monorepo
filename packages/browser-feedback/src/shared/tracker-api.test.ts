import { describe, expect, test } from "vitest";
import { decodeAgentIdentityHeader } from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import {
  buildTrackerActor,
  createTrackerIssue,
  fetchTrackerBootstrap,
  TrackerApiError,
  uploadTrackerAttachment,
  type FetchLike,
} from "./tracker-api.ts";

const CreatedBodySchema = z.object({
  stateType: z.string(),
  projectSlug: z.string().optional(),
  labels: z.array(z.string()),
  attachmentIds: z.array(z.string()),
});

const failingFetch: FetchLike = () =>
  Promise.reject(new TypeError("Failed to fetch"));

describe("tracker-api", () => {
  test("uploads attachment with valid base64 X-Tracker-Actor header and multipart file", async () => {
    let capturedHeaders: Headers | undefined;
    let capturedForm: FormData | undefined;
    const fakeFetch: FetchLike = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      if (init?.body instanceof FormData) {
        capturedForm = init.body;
      }
      return Response.json(
        {
          id: "att-123",
          filename: "screenshot.png",
          url: "/attachments/att-123/screenshot.png",
          contentType: "image/png",
          sizeBytes: 4,
        },
        { status: 201 },
      );
    };

    const actor = buildTrackerActor(
      { actorKey: "human:jerred", actorName: "Jerred" },
      "0.1.0",
    );
    const uploaded = await uploadTrackerAttachment({
      baseUrl: "https://tracker.tailnet-1a49.ts.net/",
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" }),
      filename: "screenshot.png",
      actor,
      fetch: fakeFetch,
    });

    expect(uploaded.id).toBe("att-123");
    expect(uploaded.url).toBe("/attachments/att-123/screenshot.png");

    const encodedActor = capturedHeaders?.get("X-Tracker-Actor") ?? "";
    expect(encodedActor.length).toBeGreaterThan(10);
    const decoded = decodeAgentIdentityHeader(encodedActor);
    expect(decoded.key).toBe("human:jerred");
    expect(decoded.kind).toBe("human");
    expect(decoded.metadata.harness).toBe("browser-feedback");
    expect(capturedForm?.get("file")).toBeInstanceOf(Blob);
  });

  test("creates a Triage issue in Team AI via tRPC plain JSON", async () => {
    let capturedBody: z.infer<typeof CreatedBodySchema> | undefined;
    const fakeFetch: FetchLike = async (input, init) => {
      const requestUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      expect(requestUrl).toBe(
        "https://tracker.tailnet-1a49.ts.net/trpc/issues.create",
      );
      if (typeof init?.body === "string") {
        capturedBody = CreatedBodySchema.parse(JSON.parse(init.body));
      }
      return Response.json({
        result: {
          data: {
            id: "issue-uuid",
            identifier: "AI-2900",
            title: "The Storm: Broken legend",
          },
        },
      });
    };

    const actor = buildTrackerActor(
      { actorKey: "human:jerred", actorName: "Jerred" },
      "0.1.0",
    );
    const created = await createTrackerIssue({
      baseUrl: "https://tracker.tailnet-1a49.ts.net",
      actor,
      teamKey: "AI",
      title: "The Storm: Broken legend",
      description: "Details",
      kind: "bug",
      urgency: "medium",
      projectSlug: "the-storm",
      labels: ["browser-feedback"],
      attachmentIds: ["att-123"],
      fetch: fakeFetch,
    });

    expect(created.identifier).toBe("AI-2900");
    expect(capturedBody?.stateType).toBe("triage");
    expect(capturedBody?.projectSlug).toBe("the-storm");
    expect(capturedBody?.labels).toEqual(["browser-feedback"]);
    expect(capturedBody?.attachmentIds).toEqual(["att-123"]);
  });

  test("classifies network failures as unreachable TrackerApiError", async () => {
    let caught: unknown;
    try {
      await fetchTrackerBootstrap("https://tracker.tailnet-1a49.ts.net", {
        fetch: failingFetch,
      });
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TrackerApiError);
    if (caught instanceof TrackerApiError) {
      expect(caught.kind).toBe("unreachable");
    }
  });
});
