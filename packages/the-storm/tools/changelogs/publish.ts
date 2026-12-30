import path from "node:path";
import { loadUpdatesCatalog } from "./schema.ts";
import { checkRelease } from "./check.ts";
import { renderDiscordUpdate, renderForumAnnouncement } from "./render.ts";

const DISCORD_UPDATES_CHANNEL_ID = "1119119161533157399";
const DISCORD_SECRET_REF =
  "op://v64ocnykdqju4ui6j6pua56xw4/yqp25gif2grm5gkg6l44e6vmxy/DISCORD_BOT_TOKEN";

function writeLine(line = ""): void {
  process.stdout.write(`${line}\n`);
}

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");

function runOrThrow(
  cmd: string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    stdin?: string;
  } = {},
): string {
  const proc = Bun.spawnSync(cmd, {
    cwd: options.cwd ?? REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    env: options.env ?? Bun.env,
    stdin:
      options.stdin === undefined
        ? undefined
        : new TextEncoder().encode(options.stdin),
  });
  const stdout = new TextDecoder().decode(proc.stdout);
  const stderr = new TextDecoder().decode(proc.stderr);
  if (proc.exitCode !== 0) {
    throw new Error(
      `Command failed (${String(proc.exitCode)}): ${cmd.join(" ")}\n${stderr.trim()}`,
    );
  }
  return stdout.trim();
}

function publishToDiscord(content: string): void {
  const payload = JSON.stringify({ content });
  const script = [
    "curl -fsS -X POST",
    '-H "Authorization: Bot $DISCORD_BOT_TOKEN"',
    '-H "Content-Type: application/json"',
    "--data-binary @-",
    `"https://discord.com/api/v10/channels/${DISCORD_UPDATES_CHANNEL_ID}/messages"`,
  ].join(" ");
  const output = runOrThrow(
    [
      path.join(REPO_ROOT, "scripts/onepassword/with-service-account.sh"),
      "op",
      "run",
      "--",
      "sh",
      "-c",
      script,
    ],
    {
      cwd: REPO_ROOT,
      env: { ...Bun.env, DISCORD_BOT_TOKEN: DISCORD_SECRET_REF },
      stdin: payload,
    },
  );
  writeLine(`Discord #updates published: ${output}`);
}

function publishToForum(payloadJson: string): void {
  const pod = runOrThrow([
    "kubectl",
    "-n",
    "storm-forum",
    "get",
    "pods",
    "-l",
    "app.kubernetes.io/name=storm-forum",
    "-o",
    "jsonpath={.items[0].metadata.name}",
  ]);
  if (pod === "") {
    throw new Error("Could not find a running storm-forum pod");
  }
  const output = runOrThrow(
    [
      "kubectl",
      "-n",
      "storm-forum",
      "exec",
      "-i",
      pod,
      "--",
      "php",
      "/app/forum/cmd.php",
      "storm:announce",
      "--publish",
      "--json",
    ],
    { stdin: payloadJson },
  );
  writeLine(`ts-mc.net forum published: ${output}`);
}

export async function runPublishCli(args: readonly string[]): Promise<void> {
  const releaseId = args.find((arg) => !arg.startsWith("--"));
  const wantDiscord = args.includes("--discord") || !args.includes("--forum");
  const wantForum = args.includes("--forum") || !args.includes("--discord");
  const live = args.includes("--live");
  const checkUrls = live || args.includes("--check-urls");

  const catalog = await loadUpdatesCatalog();
  const release =
    releaseId === undefined
      ? catalog.releases[0]
      : catalog.releases.find((item) => item.meta.id === releaseId);

  if (release === undefined) {
    console.error(`Release "${releaseId ?? ""}" not found in updates.yml`);
    process.exit(1);
  }

  const issues = await checkRelease(release, { checkUrls });
  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`[${issue.releaseId}] (${issue.gate}) ${issue.message}`);
    }
    process.exit(1);
  }

  const discord = renderDiscordUpdate(release);
  const forum = renderForumAnnouncement(release);

  if (!live) {
    writeLine(`=== DRY RUN (${release.meta.id}) — pass --live to publish ===`);
    if (wantDiscord) {
      writeLine("\n--- Discord #updates ---");
      writeLine(discord);
      writeLine(`(${String(discord.length)} / 2000 chars)`);
    }
    if (wantForum) {
      writeLine("\n--- ts-mc.net News & Announcements (storm:announce) ---");
      writeLine(`Title: ${forum.title}`);
      writeLine(`Key:   ${forum.key}`);
      writeLine("");
      writeLine(forum.message);
    }
    return;
  }

  if (wantDiscord) {
    publishToDiscord(discord);
  }
  if (wantForum) {
    publishToForum(JSON.stringify(forum));
  }
}
