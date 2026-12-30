import path from "node:path";
import type { Viewport } from "@shepherdjerred/browser/contract";
import { z } from "zod";
import { resolveBrowserRepoRoot } from "#lib/browser/spawn.ts";

export const WaitUntilSchema = z.enum([
  "commit",
  "domcontentloaded",
  "load",
  "networkidle",
]);

export const LoadStateSchema = z.enum([
  "load",
  "domcontentloaded",
  "networkidle",
]);

export const BROWSER_HELP = `
toolkit browser — first-party browser automation CLI (AF_UNIX daemon + k8s client)

Usage:
  toolkit browser daemon start|stop|status|logs [--ttl 4h] [--json]
  toolkit browser doctor [--json]
  toolkit browser setup [--extensions-only]
  toolkit browser upgrade [--extensions-only]
  toolkit browser reap [--json]

  toolkit browser session create [--agent <id>] [--profile <name>] [--extensions] [--headed] [--humanize] [--viewport WxH] [--theme dark|light] [--record-video] [--ttl 30m] [--json]
  toolkit browser session list [--json]
  toolkit browser session revoke <sessionId> [--json]

  toolkit browser profile list [--json]
  toolkit browser profile create <name> [--json]
  toolkit browser profile start <name> [--headed] [--no-extensions] [--viewport WxH] [--json]
  toolkit browser profile stop <name> [--json]

  toolkit browser open <url> [--session <id>] [--profile <name>] [--wait-until domcontentloaded|load|networkidle] [--json]
  toolkit browser nav <url> --tab <id> [--wait-until ...] [--json]
  toolkit browser tab list [--session <id>] [--profile <name>] [--json]
  toolkit browser tab close <tabId> [--json]

  toolkit browser snap --tab <id> [-i|--interactive] [--diff] [--selector <css>] [--depth <n>] [--max-chars <n>] [--json]
  toolkit browser click|dblclick|hover|check|uncheck --tab <id> <ref-or-selector> [--force] [--json]
  toolkit browser fill|type --tab <id> <ref-or-selector> <text> [--json]
  toolkit browser fill-secret --tab <id> <ref-or-selector> --lease <leaseId> --field <slot> [--json]
  toolkit browser tab-state --tab <id> [--json]
  toolkit browser press --tab <id> <key> [--ref <ref>] [--json]
  toolkit browser select --tab <id> <ref-or-selector> <value> [--json]
  toolkit browser scroll --tab <id> [--dx <n>] [--dy <n>] [--json]

  toolkit browser text|html|url|console|errors --tab <id> [--clear] [--json]
  toolkit browser network --tab <id> [--filter <substr>] [--method <M>] [--status <N>] [--limit <N>] [--clear] [--json]
  toolkit browser frame --tab <id> <main|ref|name-or-url> [--json]
  toolkit browser emulation --tab <id> [--viewport WxH] [--theme dark|light] [--json]
  toolkit browser wait --tab <id> [--selector <css>] [--load load|domcontentloaded|networkidle] [--timeout <ms>]
  toolkit browser eval --tab <id> <expression> [--json]
  toolkit browser screenshot --tab <id> -o <path> [--full] [--selector <css>] [--ref <ref>] [--format png|jpeg] [--json]
  toolkit browser capture --tab <id> -o <dir> [--full] [-i] [--json]
  toolkit browser diff <before.png> <after.png> [-o <diff.png>] [--threshold 18] [--json]
  toolkit browser reports list [--query <text>] [--limit <n>] [--local] [--json]
  toolkit browser reports view <reportId> [-o <screenshot.jpg>] [--local] [--json]
  toolkit browser reports create --tab <id> --reason <text> [--json]
      Failure reports from the cluster browser, read through Hub. --local reads
      this machine's; create always reports a page open on this machine.

  toolkit browser record save --tab <id> -o <path.webm> [--json]
`.trim();

export function parseViewport(raw: string | undefined): Viewport | undefined {
  if (raw === undefined) return undefined;
  const match = /^(\d+)x(\d+)$/iu.exec(raw.trim());
  if (match === null) {
    throw new Error(
      `Invalid --viewport "${raw}" (expected WxH, e.g. 1440x900)`,
    );
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

export function splitRefOrSelector(target: string): {
  readonly ref?: string | undefined;
  readonly selector?: string | undefined;
} {
  if (/^@?(?:f\d+)?e\d+$/iu.test(target.trim())) {
    return { ref: target.trim().replace(/^@/u, "") };
  }
  if (target.startsWith("css:")) {
    return { selector: target.slice(4) };
  }
  return { selector: target };
}

export function requireTabId(value: string | undefined): string {
  if (value === undefined || value.trim().length === 0) {
    throw new Error("--tab <tabId> is required");
  }
  return value.trim();
}

export function printOut(
  data: unknown,
  asJson: boolean,
  humanText?: string,
): void {
  if (asJson || humanText === undefined) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(humanText);
}

export async function runBrowserServerScript(
  scriptName: "setup-cli.ts" | "diff-cli.ts",
  args: readonly string[],
): Promise<void> {
  const root = await resolveBrowserRepoRoot();
  const script = path.join(
    root,
    "packages",
    "browser",
    "src",
    "server",
    scriptName,
  );
  const bun = Bun.which("bun");
  if (bun === null) {
    throw new Error("bun is required on PATH to run browser helper scripts.");
  }
  const proc = Bun.spawn([bun, "run", script, ...args], {
    cwd: process.cwd(),
    stdout: "inherit",
    stderr: "inherit",
    env: Bun.env,
    windowsHide: true,
  });
  const code = await proc.exited;
  if (code !== 0) {
    process.exitCode = code;
  }
}
