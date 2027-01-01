import { z } from "zod";

export const CreatedIssuePayloadSchema = z.object({
  teamKey: z.string(),
  stateType: z.string(),
  title: z.string(),
  description: z.string(),
  labels: z.array(z.string()),
  attachmentIds: z.array(z.string()),
});
export type CreatedIssuePayload = z.infer<typeof CreatedIssuePayloadSchema>;

export type RecordedUpload = {
  readonly actorHeader: string | undefined;
  readonly filename: string;
  readonly size: number;
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

export function startMockServers(): {
  readonly trackerUrl: string;
  readonly fixtureUrl: string;
  readonly uploads: RecordedUpload[];
  readonly createdIssues: CreatedIssuePayload[];
  setOnline: (online: boolean) => void;
  close: () => Promise<void>;
} {
  const uploads: RecordedUpload[] = [];
  const createdIssues: CreatedIssuePayload[] = [];
  let trackerOnline = true;

  const trackerServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (!trackerOnline) {
        return new Response("Offline", { status: 503, headers: CORS_HEADERS });
      }
      if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      const url = new URL(req.url);
      if (
        req.method === "GET" &&
        url.pathname.startsWith("/trpc/meta.bootstrap")
      ) {
        return Response.json(
          {
            result: {
              data: {
                teams: [{ id: "team-ai", key: "AI", name: "ai" }],
                projects: [
                  {
                    id: "proj-storm",
                    slug: "the-storm",
                    name: "The Storm",
                    color: "#22c55e",
                    archivedAt: null,
                  },
                ],
                labels: [
                  {
                    id: "lbl-bf",
                    teamId: "team-ai",
                    name: "browser-feedback",
                    color: "#0EA5E9",
                  },
                ],
              },
            },
          },
          { headers: CORS_HEADERS },
        );
      }

      if (url.pathname === "/api/attachments" && req.method === "POST") {
        const raw = new Uint8Array(await req.arrayBuffer());
        const text = new TextDecoder("latin1").decode(raw);
        const filenameMatch = /filename="([^"]+)"/u.exec(text);
        const filename = filenameMatch?.[1] ?? "attachment.bin";
        const id = `att-${String(uploads.length + 1)}`;
        uploads.push({
          actorHeader: req.headers.get("x-tracker-actor") ?? undefined,
          filename,
          size: raw.byteLength,
        });
        return Response.json(
          {
            id,
            filename,
            url: `/attachments/${id}/${filename}`,
            contentType: filename.endsWith(".png")
              ? "image/png"
              : "application/json",
            sizeBytes: raw.byteLength,
          },
          { status: 201, headers: CORS_HEADERS },
        );
      }

      if (
        req.method === "POST" &&
        url.pathname.startsWith("/trpc/issues.create")
      ) {
        const payload = CreatedIssuePayloadSchema.parse(await req.json());
        createdIssues.push(payload);
        const num = 2900 + createdIssues.length;
        return Response.json(
          {
            result: {
              data: {
                id: `issue-${String(num)}`,
                identifier: `AI-${String(num)}`,
                title: payload.title,
              },
            },
          },
          { headers: CORS_HEADERS },
        );
      }

      return new Response("Not found", { status: 404, headers: CORS_HEADERS });
    },
  });

  const fixtureServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/fail") {
        return Response.json(
          { error: "Database connection failed" },
          { status: 500 },
        );
      }
      return new Response(
        `<!doctype html>
      <html>
        <head><title>Fixture Site</title></head>
        <body style="font-family: sans-serif; padding: 32px;">
          <h1 data-testid="hero-heading">Production Fixture Page</h1>
          <button id="broken-btn" type="button">Broken Action</button>
          <script>
            console.error("Fixture console error with Bearer topsecretvalue123");
            fetch("/api/fail").catch(() => {});
          </script>
        </body>
      </html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    },
  });

  return {
    trackerUrl: `http://127.0.0.1:${String(trackerServer.port)}`,
    fixtureUrl: `http://127.0.0.1:${String(fixtureServer.port)}`,
    uploads,
    createdIssues,
    setOnline(online: boolean) {
      trackerOnline = online;
    },
    async close() {
      await Promise.all([trackerServer.stop(true), fixtureServer.stop(true)]);
    },
  };
}
