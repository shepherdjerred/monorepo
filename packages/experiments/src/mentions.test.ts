import { expect, it, vi } from "vitest";
import { z } from "zod";
import { createPublicExperimentServer, EXPERIMENTS_TRPC_PATH } from "./app.ts";
import {
  EXPERIMENTS_API_PATH,
  ExperimentSchema,
  type Experiment,
} from "./contract.ts";
import { createMemoryExperimentStore } from "./store.ts";

const machineHeaders = {
  authorization: "Bearer toolkit-test",
  "content-type": "application/json",
};

const MentionItemSchema = z.object({
  identifier: z.string(),
  kind: z.enum(["tracker-issue", "forum-thread", "incident"]),
  title: z.string(),
  status: z.string(),
  url: z.string(),
  reasons: z.array(z.enum(["relation", "link", "mention"])),
  snippet: z.string().nullable(),
  updatedAt: z.string(),
});
const MentionsEnvelopeSchema = z.object({
  result: z.object({
    data: z.object({
      ref: z.string(),
      queriedRefs: z.array(z.string()),
      items: z.array(MentionItemSchema),
      sources: z.array(
        z.object({
          source: z.string(),
          status: z.enum(["ok", "unavailable"]),
          error: z.string().optional(),
          items: z.array(MentionItemSchema),
        }),
      ),
    }),
  }),
});

type PublicApp = ReturnType<typeof createPublicExperimentServer>["app"];

async function createExperiment(
  app: PublicApp,
  payload: object,
): Promise<Experiment> {
  const response = await app.request(EXPERIMENTS_API_PATH, {
    method: "POST",
    headers: machineHeaders,
    body: JSON.stringify(payload),
  });
  return ExperimentSchema.parse(await response.json());
}

async function callTrpcMentions(
  app: PublicApp,
  input: { id: string; limit?: number },
): Promise<{ status: number; body: unknown }> {
  const encoded = encodeURIComponent(JSON.stringify(input));
  const response = await app.request(
    `${EXPERIMENTS_TRPC_PATH}/experiments.mentions?input=${encoded}`,
    {
      method: "GET",
      headers: { authorization: "Bearer toolkit-test" },
    },
  );
  return { status: response.status, body: await response.json() };
}

it("resolves EXP-N experiment, extracts canonical refs, queries Tracker and Incidents with localOnly=1, and merges items", async () => {
  const store = createMemoryExperimentStore();
  const seenUrls: string[] = [];
  const mentionsFetch = vi.fn<
    (input: string, init?: RequestInit) => Promise<Response>
  >((url) => {
    seenUrls.push(url);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("localOnly")).toBe("1");
    const ref = parsed.searchParams.get("ref");
    if (parsed.origin === "https://tracker.internal") {
      expect(parsed.pathname).toBe("/api/mentions");
      return Promise.resolve(
        Response.json({
          ref,
          kind: "tracker-issue",
          items:
            ref === "AI-42"
              ? [
                  {
                    identifier: "AI-99",
                    kind: "tracker-issue",
                    title: "Follow up on AI-42 rollout",
                    status: "In Progress",
                    url: "https://tracker.tailnet-1a49.ts.net/issues/AI-99",
                    reasons: ["mention"],
                    snippet: "Tracks AI-42 and INC-7 metrics",
                    updatedAt: "2026-11-28T10:00:00.000Z",
                  },
                ]
              : [],
          sources: [
            { source: "tracker-issues", status: "ok", items: [] },
            { source: "tracker-forum", status: "ok", items: [] },
          ],
        }),
      );
    }
    expect(parsed.origin).toBe("https://incidents.internal");
    expect(parsed.pathname).toBe("/mentions");
    return Promise.resolve(
      Response.json({
        ref,
        kind: "incident",
        items:
          ref === "INC-7"
            ? [
                {
                  identifier: "INC-7",
                  kind: "incident",
                  title: "Cache latency spike",
                  status: "resolved",
                  url: "https://hub.tailnet-1a49.ts.net/incidents/INC-7",
                  reasons: ["link"],
                  snippet: "Linked during AI-42 triage",
                  updatedAt: "2026-11-28T12:00:00.000Z",
                },
              ]
            : [],
        sources: [{ source: "incidents", status: "ok", items: [] }],
      }),
    );
  });

  const { app } = createPublicExperimentServer({
    store,
    now: () => new Date("2026-11-28T12:00:00.000Z"),
    verifyOperator: () =>
      Promise.resolve({ status: 401, error: "Untrusted peer" }),
    machineToken: "toolkit-test",
    trackerUrl: "https://tracker.internal/",
    incidentsApiUrl: "https://incidents.internal/",
    mentionsFetch,
  });

  const created = await createExperiment(app, {
    requestId: crypto.randomUUID(),
    title: "Reduce cache misses after INC-7",
    owner: "jerred",
    plan: { hypothesis: "Fixes regression tracked in AI-42" },
  });
  expect(created.identifier).toBe("EXP-1");

  const response = await callTrpcMentions(app, { id: "EXP-1", limit: 10 });
  expect(response.status).toBe(200);
  const result = MentionsEnvelopeSchema.parse(response.body).result.data;

  expect(result.ref).toBe("EXP-1");
  expect(result.queriedRefs).toEqual(["INC-7", "AI-42"]);
  expect(result.items.map((item) => item.identifier)).toEqual([
    "INC-7",
    "AI-99",
  ]);
  expect(result.sources.every((source) => source.status === "ok")).toBe(true);
  expect(seenUrls).toHaveLength(4);
});

it("preserves partial upstream unavailable statuses and AbortController timeouts", async () => {
  const store = createMemoryExperimentStore();
  const mentionsFetch = vi.fn<
    (input: string, init?: RequestInit) => Promise<Response>
  >((url, init) => {
    const parsed = new URL(url);
    if (parsed.origin === "https://tracker.internal") {
      return Promise.resolve(
        Response.json({
          ref: "AI-10",
          kind: "tracker-issue",
          items: [
            {
              identifier: "AI-11",
              kind: "tracker-issue",
              title: "Related issue",
              status: "Todo",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-11",
              reasons: ["relation"],
              snippet: null,
              updatedAt: "2026-11-28T09:00:00.000Z",
            },
          ],
          sources: [
            { source: "tracker-issues", status: "ok", items: [] },
            {
              source: "tracker-forum",
              status: "unavailable",
              error: "Forum DB timeout",
              items: [],
            },
          ],
        }),
      );
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          const reason: unknown = init.signal?.reason;
          reject(reason instanceof Error ? reason : new Error("Aborted"));
        },
        { once: true },
      );
    });
  });

  const { app } = createPublicExperimentServer({
    store,
    now: () => new Date("2026-11-28T12:00:00.000Z"),
    verifyOperator: () =>
      Promise.resolve({ status: 401, error: "Untrusted peer" }),
    machineToken: "toolkit-test",
    trackerUrl: "https://tracker.internal",
    incidentsApiUrl: "https://incidents.internal",
    mentionsTimeoutMs: 40,
    mentionsFetch,
  });

  const created = await createExperiment(app, {
    requestId: crypto.randomUUID(),
    title: "Verify partial outages",
    owner: "jerred",
  });
  await app.request(`${EXPERIMENTS_API_PATH}/${created.id}/link`, {
    method: "POST",
    headers: machineHeaders,
    body: JSON.stringify({
      requestId: crypto.randomUUID(),
      expectedRevision: created.revision,
      link: { kind: "tracker", issue: "AI-10" },
    }),
  });

  const response = await callTrpcMentions(app, { id: created.id });
  expect(response.status).toBe(200);
  const result = MentionsEnvelopeSchema.parse(response.body).result.data;

  expect(result.items.map((item) => item.identifier)).toEqual(["AI-11"]);
  const byName = new Map(result.sources.map((s) => [s.source, s]));
  expect(byName.get("tracker-issues")?.status).toBe("ok");
  expect(byName.get("tracker-forum")).toMatchObject({
    status: "unavailable",
    error: "Forum DB timeout",
  });
  expect(byName.get("incidents")?.status).toBe("unavailable");
  expect(byName.get("incidents")?.error).toContain("Timed out after 40ms");
});

it("returns empty mentions without calling upstreams when no canonical refs exist, and 404 for unknown experiment", async () => {
  const store = createMemoryExperimentStore();
  const mentionsFetch =
    vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
  const { app } = createPublicExperimentServer({
    store,
    now: () => new Date("2026-11-28T12:00:00.000Z"),
    verifyOperator: () =>
      Promise.resolve({ status: 401, error: "Untrusted peer" }),
    machineToken: "toolkit-test",
    trackerUrl: "https://tracker.internal",
    incidentsApiUrl: "https://incidents.internal",
    mentionsFetch,
  });

  const created = await createExperiment(app, {
    requestId: crypto.randomUUID(),
    title: "Standalone experiment without refs",
    owner: "jerred",
  });

  const emptyRes = await callTrpcMentions(app, { id: created.id });
  expect(emptyRes.status).toBe(200);
  const parsed = MentionsEnvelopeSchema.parse(emptyRes.body).result.data;
  expect(parsed.queriedRefs).toEqual([]);
  expect(parsed.items).toEqual([]);
  expect(parsed.sources).toEqual([]);
  expect(mentionsFetch).not.toHaveBeenCalled();

  const missingRes = await callTrpcMentions(app, { id: "EXP-999" });
  expect(missingRes.status).toBe(404);
});
