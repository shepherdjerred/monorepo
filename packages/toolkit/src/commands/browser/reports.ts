import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { BrowserTrpcClient } from "@shepherdjerred/browser/client";
import type { FailureReport } from "@shepherdjerred/browser/report-contract";
import type { AppRouter } from "@shepherdjerred/browser/trpc-contract";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { getBrowserClient } from "#lib/browser/spawn.ts";
import { hubBaseUrl } from "#lib/incidents/client.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import { timedFetch } from "#lib/trpc-link.ts";
import { printOut, requireTabId } from "./helpers.ts";

/** Hub holds the cluster browser's credential and checks who is asking. */
async function clusterClient(): Promise<BrowserTrpcClient> {
  const config = await loadToolkitConfig({ environment: Bun.env });
  const hub = hubBaseUrl(
    Bun.env["HUB_URL"] ?? (await config.value("opsDashboardUrl")),
  );
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpBatchLink({
        url: `${hub}/api/browsers/trpc`,
        fetch: timedFetch(15_000),
      }),
    ],
  });
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0
    ? []
    : ["", title, ...lines.map((line) => `  ${line}`)];
}

/** The time of day; the report's own line has the date. */
function clock(timestamp: string): string {
  return timestamp.slice(11, 19);
}

export function formatReport(
  report: FailureReport,
  screenshotPath: string | null,
): string {
  const { screenshot } = report;
  return [
    report.reason,
    "",
    `Report:     ${report.id}`,
    `Time:       ${report.createdAt}`,
    `Page:       ${report.title === "" ? "(no title)" : report.title}`,
    `Address:    ${report.url}`,
    `Browser:    ${report.host} · ${report.profileName ?? "temporary profile"} · ${report.scope}`,
    `Screenshot: ${
      screenshot.status === "saved"
        ? (screenshotPath ?? "missing")
        : `${screenshot.status} (${screenshot.reason})`
    }`,
    ...section(
      "Steps",
      report.steps.map(
        (step) =>
          `${clock(step.timestamp)} ${step.ok ? "ok    " : "FAILED"} ${step.step}${
            step.count > 1 ? ` (x${String(step.count)})` : ""
          }`,
      ),
    ),
    ...section(
      "Failed requests",
      report.failedRequests.map(
        (request) =>
          `${clock(request.timestamp)} ${
            request.status === null
              ? (request.error ?? "no answer")
              : String(request.status)
          } ${request.method} ${request.url}`,
      ),
    ),
    ...section(
      "Browser errors",
      report.browserErrors.map(
        (entry) => `${clock(entry.timestamp)} ${entry.message}`,
      ),
    ),
  ].join("\n");
}

export async function handleReportsSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      local: { type: "boolean", default: false },
      query: { type: "string" },
      limit: { type: "string" },
      output: { type: "string", short: "o" },
      tab: { type: "string" },
      reason: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const [verb, id] = positionals;
  if (verb === "create") {
    if (values.reason === undefined) throw new Error("--reason is required");
    const client = await getBrowserClient();
    const reportId = await client.reports.create.mutate({
      tabId: requireTabId(values.tab),
      reason: values.reason,
    });
    printOut({ reportId }, values.json, reportId ?? "Reports are off");
    return;
  }

  const client = values.local
    ? await getBrowserClient()
    : await clusterClient();
  if (verb === "list") {
    const reports = await client.reports.list.query({
      query: values.query,
      limit: values.limit === undefined ? 20 : Number(values.limit),
    });
    printOut(
      reports,
      values.json,
      reports.length === 0
        ? "No failure reports."
        : reports
            .map(
              (report) =>
                `${report.id}  ${report.createdAt}\n  ${report.reason}\n  ${report.url}`,
            )
            .join("\n"),
    );
    return;
  }
  if (verb === "view" && id !== undefined) {
    const { report, screenshotBase64 } = await client.reports.get.query({ id });
    let screenshotPath: string | null = null;
    if (screenshotBase64 !== null) {
      screenshotPath = path.resolve(
        values.output ??
          path.join(os.tmpdir(), "browser-reports", `${report.id}.jpg`),
      );
      await mkdir(path.dirname(screenshotPath), { recursive: true });
      await Bun.write(screenshotPath, Buffer.from(screenshotBase64, "base64"));
    }
    printOut(
      { report, screenshotPath },
      values.json,
      formatReport(report, screenshotPath),
    );
    return;
  }
  throw new Error(
    "Usage: toolkit browser reports list|view <reportId>|create --tab <id> --reason <text>",
  );
}
