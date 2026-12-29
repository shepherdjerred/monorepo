import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  readIrisSecretsEnv,
  type IrisDaemonConfig,
} from "#src/config/paths.ts";
import {
  irisAppleDataBinaryPath,
  irisPersonalDataDir,
} from "#src/node/broker-executors.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

export function isWithinHeartbeatHours(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const totalMinutes = (hour === 24 ? 0 : hour) * 60 + minute;
  return totalMinutes >= 8 * 60 + 30 && totalMinutes < 22 * 60;
}

async function runReadOnlyCli(
  binDir: string,
  command: string,
  args: readonly string[],
  env: Record<string, string>,
): Promise<string> {
  const executable = path.join(binDir, command);
  try {
    const res = await spawnAndCapture([executable, ...args], {
      timeoutMs: 15_000,
      env,
    });
    if (res.exitCode !== 0) {
      return `ERR(${String(res.exitCode)}): ${(res.stderr || res.stdout).trim().slice(0, 160)}`;
    }
    return res.stdout.trim();
  } catch (error) {
    return `EXC: ${error instanceof Error ? error.message : String(error)}`;
  }
}

const MessageRecordSchema = z
  .object({
    chat_id: z.union([z.string(), z.number()]).optional(),
    chat: z.string().optional(),
    from: z.string().optional(),
    sender: z.string().optional(),
  })
  .loose();

function normalizeDigits(raw: string): string {
  return raw.replaceAll(/\D/gu, "");
}

function filterMessagesJson(
  raw: string,
  excludePhones: readonly string[] = [],
): unknown {
  const excludedTokens = new Set<string>(["iris", "hermes", "5508"]);
  for (const phone of excludePhones) {
    const digits = normalizeDigits(phone);
    if (digits.length >= 4) excludedTokens.add(digits.slice(-4));
    if (digits.length >= 10) excludedTokens.add(digits.slice(-10));
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return parsed;
    return parsed.filter((item) => {
      const check = MessageRecordSchema.safeParse(item);
      if (!check.success) return true;
      const rec = check.data;
      const haystack = [
        String(rec.chat_id ?? ""),
        rec.chat ?? "",
        rec.from ?? "",
        rec.sender ?? "",
      ]
        .join(" ")
        .toLowerCase();
      for (const token of excludedTokens) {
        if (haystack.includes(token)) return false;
      }
      return true;
    });
  } catch {
    return raw;
  }
}

async function findLatestCourseworkDir(
  homeDir: string,
): Promise<string | null> {
  const gitDir = path.join(homeDir, "git");
  const entries = await readdir(gitDir, { withFileTypes: true }).catch(
    () => [],
  );
  const workspaces: { readonly dir: string; readonly mtimeMs: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith("-workspace")) continue;
    const schedPath = path.join(gitDir, entry.name, "SCHEDULE.md");
    const info = await stat(schedPath).catch(() => null);
    if (info?.isFile() === true) {
      workspaces.push({
        dir: path.join(gitDir, entry.name),
        mtimeMs: info.mtimeMs,
      });
    }
  }
  workspaces.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return workspaces[0]?.dir ?? null;
}

async function readNewestSchoolDigest(homeDir: string): Promise<string> {
  const latestDir = await findLatestCourseworkDir(homeDir);
  if (latestDir === null) return "";
  try {
    const scheduleRaw = await readFile(
      path.join(latestDir, "SCHEDULE.md"),
      "utf8",
    );
    const schedule = scheduleRaw.trim();
    const emptyProjects: string[] = [];
    const projects = await readdir(path.join(latestDir, "projects")).catch(
      () => emptyProjects,
    );
    const todayPt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
    }).format(new Date());
    return JSON.stringify({
      date: todayPt,
      workspace: path.basename(latestDir),
      projects: projects.toSorted(),
      schedule,
    });
  } catch {
    return "";
  }
}

export async function computeHeartbeatDigestHash(
  config: IrisDaemonConfig,
  excludePhones: readonly string[] = [],
): Promise<string> {
  if (config.fixtureMode) {
    const fixtureOverride = await readFile(
      path.join(config.runDir, "fixture-digest.txt"),
      "utf8",
    ).catch(() => "fixture-digest");
    return createHash("sha256").update(fixtureOverride.trim()).digest("hex");
  }

  const homeDir = os.homedir();
  const personalDataDir = irisPersonalDataDir(config.irisHome);
  const secretEnv = await readIrisSecretsEnv(config.secretsDir);
  const baseEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(Bun.env)) {
    if (typeof value === "string" && !key.startsWith("LLM_GATEWAY_")) {
      baseEnv[key] = value;
    }
  }
  baseEnv["IRIS_APPLE_DATA"] = irisAppleDataBinaryPath(config.irisHome);
  const facetEnv: Record<string, string> = { ...baseEnv };
  for (const key of ["MCP_FACET_API_KEY", "FACET_URL"] as const) {
    const val = secretEnv[key];
    if (val !== undefined && val !== "") facetEnv[key] = val;
  }

  const [msgsRaw, mailRaw, calRaw, facetRaw, school] = await Promise.all([
    runReadOnlyCli(
      personalDataDir,
      "msgs",
      ["--json", "recent", "--since", "24h", "-n", "40"],
      baseEnv,
    ),
    runReadOnlyCli(
      personalDataDir,
      "mail",
      ["--json", "recent", "--unread", "-n", "20"],
      baseEnv,
    ),
    runReadOnlyCli(
      personalDataDir,
      "cal",
      ["--json", "list", "--days", "2"],
      baseEnv,
    ),
    runReadOnlyCli(personalDataDir, "facet", ["summary"], facetEnv),
    readNewestSchoolDigest(homeDir),
  ]);
  const payload = JSON.stringify({
    msgs: filterMessagesJson(msgsRaw, excludePhones),
    mail: mailRaw,
    cal: calRaw,
    facet: facetRaw,
    school,
  });
  return createHash("sha256").update(payload).digest("hex");
}
