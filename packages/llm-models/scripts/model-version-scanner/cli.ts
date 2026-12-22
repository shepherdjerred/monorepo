import { lstat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { loadReleasePlan } from "./releases.ts";
import { scanUsage } from "./usage.ts";

const catalogPath = "packages/llm-models/src/catalog.json";
const help =
  "Usage: bun run packages/llm-models/scripts/model-version-scanner/cli.ts scan [--repo <checkout>] [--format text|json]";
const CatalogObjectSchema = z.record(z.string(), z.unknown());

async function git(directory: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], {
    cwd: directory,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [output, error, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed: ${error.trim()}`);
  }
  return output.trim();
}

async function scan(directory: string) {
  const repo = await git(directory, "rev-parse", "--show-toplevel");
  const revision = await git(repo, "rev-parse", "HEAD");
  await git(repo, "ls-files", "--error-unmatch", "--", catalogPath);
  const catalogFile = path.join(repo, catalogPath);
  const catalogStat = await lstat(catalogFile);
  if (!catalogStat.isFile()) {
    throw new Error(`Expected a regular catalog file at ${catalogPath}`);
  }
  const catalogText = await Bun.file(catalogFile).text();
  const releases = await loadReleasePlan(catalogText);
  const catalogIds = Object.keys(
    CatalogObjectSchema.parse(JSON.parse(catalogText)),
  );
  const usage = await scanUsage(
    repo,
    releases.knownIds,
    releases.upgrades,
    catalogIds,
  );
  const edits = [...usage.edits];
  if (releases.catalogText !== catalogText) {
    edits.push({
      path: catalogPath,
      before: catalogText,
      after: releases.catalogText,
    });
  }
  return {
    schemaVersion: 1,
    revision,
    scannedFiles: usage.scannedFiles,
    findings: [...releases.findings, ...usage.findings],
    edits,
  };
}

function describe(report: Awaited<ReturnType<typeof scan>>): string {
  const summary = `${String(report.scannedFiles)} tracked text files scanned, ${String(report.findings.length)} findings, ${String(report.edits.length)} proposed file edits (${report.revision.slice(0, 12)}).`;
  const findings = report.findings.map((finding) => {
    const location =
      "path" in finding ? `${finding.path}:${String(finding.line)} ` : "";
    const replacement =
      finding.replacement !== undefined && finding.replacement !== ""
        ? ` → ${finding.replacement}`
        : "";
    return `${location}${finding.kind} ${finding.model}${replacement} — ${finding.reason}`;
  });
  return [summary, ...findings].join("\n");
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: {
      repo: { type: "string", default: process.cwd() },
      format: { type: "string", default: "text" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (values.help === true) {
    process.stdout.write(`${help}\n`);
    return;
  }
  if (positionals.length !== 1 || positionals[0] !== "scan") {
    throw new Error(help);
  }
  if (values.format !== "text" && values.format !== "json") {
    throw new Error("--format must be text or json");
  }
  const report = await scan(values.repo);
  const output =
    values.format === "json" ? JSON.stringify(report) : describe(report);
  process.stdout.write(`${output}\n`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Model version scan incomplete: ${message}`);
    process.exitCode = 1;
  }
}
