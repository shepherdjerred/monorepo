import { createConsoleServer } from "@shepherdjerred/console-server";
import { bodyLimit } from "hono/body-limit";
import { html } from "hono/html";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { reportServerError } from "@shepherdjerred/errors-config/server";
import {
  InboundSchema,
  type Inbound,
  type IngressResult,
} from "@shepherdjerred/ops-model/support/contract.ts";

const ReportSchema = z.object({
  requestId: z.uuid(),
  title: z.string().trim().min(1).max(120),
  lesson: z.string().trim().max(240).optional(),
  body: z.string().trim().min(1).max(4000),
});
const SUBMISSION_PATH = "/submit-bsk-feedback";
// URL encoding can expand each UTF-16 code unit to nine bytes on the wire.
export const BSK_FEEDBACK_MAX_BODY_BYTES = 48 * 1024;

function layout(title: string, content: ReturnType<typeof html>) {
  return html`<!doctype html>
    <html lang="en">
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${title} | Better Skill Capped</title>
      <link rel="stylesheet" href="/form.css" />
      <main>
        <p class="site">Better Skill Capped</p>
        <h1>${title}</h1>
        ${content}
      </main>
    </html>`;
}

function form(input: Partial<z.infer<typeof ReportSchema>>, error?: string) {
  return layout(
    "Report a problem",
    html` <p>
        Send an anonymous report. You’ll get a case number for your records.
      </p>
      <p>
        OpenAI may check your report for harmful content before support staff
        view it.
      </p>
      ${error === undefined ? "" : html`<p role="alert">${error}</p>`}
      <form method="post" action="${SUBMISSION_PATH}">
        <input
          type="hidden"
          name="requestId"
          value="${input.requestId ?? crypto.randomUUID()}"
        />
        <label for="title">Subject</label>
        <input
          id="title"
          name="title"
          required
          maxlength="120"
          value="${input.title ?? ""}"
        />
        <label for="lesson">Lesson (optional)</label>
        <input
          id="lesson"
          name="lesson"
          maxlength="240"
          value="${input.lesson ?? ""}"
        />
        <label for="body">What happened?</label>
        <textarea id="body" name="body" required maxlength="4000" rows="5">
${input.body ?? ""}</textarea>
        <button type="submit">Send report</button>
      </form>`,
  );
}

const css = `
  :root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
  body { margin: 0; }
  main { max-width: 36rem; margin: 0 auto; padding: 2rem 1.25rem; }
  h1 { margin: 0.5rem 0; line-height: 1.2; }
  .site { font-weight: 650; }
  form { display: grid; gap: 0.5rem; margin-top: 1.5rem; }
  label { font-weight: 600; }
  input, textarea, button { box-sizing: border-box; font: inherit; padding: 0.65rem; }
  input, textarea { margin-bottom: 0.5rem; width: 100%; }
  button { justify-self: start; font-weight: 600; cursor: pointer; }
  :focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
`;

function asReport(
  input: Record<string, unknown>,
): Partial<z.infer<typeof ReportSchema>> {
  const limit = (key: string, length: number) => {
    const value = input[key];
    return typeof value === "string"
      ? value.slice(0, length).toWellFormed()
      : "";
  };
  return {
    requestId:
      z.uuid().safeParse(input["requestId"]).data ?? crypto.randomUUID(),
    title: limit("title", 120),
    lesson: limit("lesson", 240),
    body: limit("body", 4000),
  };
}

/** This app is mounted on the dedicated public form host only. */
export function createBskFeedback(
  origin: string,
  ingest: (event: Inbound) => Promise<IngressResult>,
) {
  const server = createConsoleServer({
    name: "support-bsk",
    port: 0,
    middleware: (app) => {
      app.use(
        secureHeaders({
          contentSecurityPolicy: {
            defaultSrc: ["'none'"],
            styleSrc: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'none'"],
            baseUri: ["'none'"],
          },
        }),
      );
      app.use(async (c, next) => {
        await next();
        c.header("Cache-Control", "no-store");
      });
      app.get("/form.css", (c) =>
        c.text(css, 200, { "Content-Type": "text/css; charset=UTF-8" }),
      );
      app.get("/", (c) =>
        c.html(form({ lesson: c.req.query("lesson")?.slice(0, 240) ?? "" })),
      );
      app.post(
        SUBMISSION_PATH,
        bodyLimit({ maxSize: BSK_FEEDBACK_MAX_BODY_BYTES }),
        async (c) => {
          if (c.req.header("origin") !== origin)
            return c.text("Invalid form origin", 403);
          const raw = await c.req.parseBody();
          const parsed = ReportSchema.safeParse(raw);
          if (!parsed.success) {
            return c.html(
              form(
                asReport(raw),
                "Enter a subject and a report of up to 4,000 characters.",
              ),
              400,
            );
          }
          const report = parsed.data;
          const event = InboundSchema.parse({
            product: "bsk",
            environment: "prod",
            channel: "bsk-web",
            eventId: report.requestId,
            conversationId: report.requestId,
            requesterId: null,
            requester: "Anonymous",
            title: report.title,
            body: report.body,
            context:
              report.lesson !== undefined && report.lesson !== ""
                ? { lesson: report.lesson }
                : {},
          });
          try {
            const receipt = await ingest(event);
            return await c.html(
              layout(
                "Report received",
                html`<p>
                  ${"id" in receipt ? `Case ${receipt.id}.` : "This form was already submitted."}
                </p>`,
              ),
            );
          } catch {
            reportServerError(new Error("Anonymous Support intake failed"), {
              operation: "bsk-intake",
            });
            return c.html(
              form(report, "Support could not save the report. Try again."),
              503,
            );
          }
        },
      );
    },
  });
  return {
    fetch: async (request: Request): Promise<Response> => {
      const path = new URL(request.url).pathname;
      const allowed =
        (request.method === "GET" && (path === "/" || path === "/form.css")) ||
        (request.method === "POST" && path === SUBMISSION_PATH);
      if (!allowed) return new Response("Not found", { status: 404 });
      const response = await server.fetch(request);
      // The console default is no-referrer, which suppresses Origin on a
      // browser form POST. Preserve it for same-origin submissions only.
      response.headers.set("Referrer-Policy", "same-origin");
      return response;
    },
  };
}
