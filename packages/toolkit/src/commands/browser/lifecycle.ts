import { parseArgs } from "node:util";
import { ColorSchemeSchema } from "@shepherdjerred/browser/contract";
import { DEFAULT_DAEMON_TTL_SECONDS } from "@shepherdjerred/browser/protocol/paths.ts";
import { parseTtl } from "@shepherdjerred/unix-socket-daemon";
import {
  browserDaemonLogPath,
  ensureBrowserDaemon,
  getBrowserClient,
  probeBrowserDaemonStatus,
  stopBrowserDaemon,
} from "#lib/browser/spawn.ts";
import { parseViewport, printOut } from "./helpers.ts";

export async function handleDaemonSubcommand(args: string[]): Promise<void> {
  const action = args[0] ?? "status";
  const { values } = parseArgs({
    args: args.slice(1),
    allowPositionals: true,
    options: {
      ttl: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });

  switch (action) {
    case "start": {
      const ttlSeconds =
        values.ttl === undefined
          ? DEFAULT_DAEMON_TTL_SECONDS
          : parseTtl(values.ttl);
      const { status, started } = await ensureBrowserDaemon(ttlSeconds);
      printOut(
        { started, status },
        values.json,
        `${started ? "Started" : "Attached to"} browser daemon (pid ${String(status.pid)}, chromium ${status.chromiumVersion ?? "missing"})`,
      );
      return;
    }
    case "stop": {
      const stopped = await stopBrowserDaemon();
      printOut(
        { stopped },
        values.json,
        stopped ? "Browser daemon stopped." : "Browser daemon was not running.",
      );
      return;
    }
    case "status": {
      const status = await probeBrowserDaemonStatus();
      if (status === null) {
        if (values.json) {
          console.log(JSON.stringify({ running: false }));
        } else {
          console.log("Browser daemon is not running.");
        }
        process.exitCode = 1;
        return;
      }
      printOut(
        status,
        values.json,
        `running pid=${String(status.pid)} chromium=${status.chromiumVersion ?? "none"} sessions=${String(status.sessions.length)} tabs=${String(status.tabs.length)} profiles=${String(status.profiles.filter((p) => p.running).length)}/${String(status.profiles.length)}`,
      );
      return;
    }
    case "logs": {
      console.log(browserDaemonLogPath());
      return;
    }
    default: {
      throw new Error(`Unknown daemon action "${action}"`);
    }
  }
}

export async function handleDoctorSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { json: { type: "boolean", default: false } },
  });
  const client = await getBrowserClient();
  const report = await client.doctor.mutate();
  printOut(
    report,
    values.json,
    [
      `Browser doctor (${report.host}, ${report.platform}, ${report.runtime}): ${report.ok ? "OK" : "ISSUES"}`,
      ...report.checks.map(
        (c) => `  [${c.ok ? "OK" : "FAIL"}] ${c.name}: ${c.detail}`,
      ),
    ].join("\n"),
  );
  if (!report.ok) process.exitCode = 1;
}

export async function handleReapSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { json: { type: "boolean", default: false } },
  });
  const client = await getBrowserClient();
  const reaped = await client.reap.mutate();
  printOut(
    { reaped },
    values.json,
    reaped.length === 0
      ? "No expired sessions."
      : `Reaped ${String(reaped.length)} session(s): ${reaped.join(", ")}`,
  );
}

export async function handleSessionSubcommand(args: string[]): Promise<void> {
  const action = args[0] ?? "list";
  const rest = args.slice(1);
  const client = await getBrowserClient();

  switch (action) {
    case "create": {
      const { values } = parseArgs({
        args: rest,
        options: {
          agent: { type: "string" },
          "agent-id": { type: "string" },
          worktree: { type: "string" },
          profile: { type: "string" },
          extensions: { type: "boolean", default: false },
          headed: { type: "boolean", default: false },
          humanize: { type: "boolean", default: false },
          viewport: { type: "string" },
          theme: { type: "string" },
          ttl: { type: "string" },
          "record-video": { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      const session = await client.sessions.create.mutate({
        agentId: values.agent ?? values["agent-id"],
        worktree: values.worktree ?? process.cwd(),
        profileName: values.profile,
        engine: "chromium",
        extensions: values.extensions,
        headed: values.headed,
        humanize: values.humanize,
        viewport: parseViewport(values.viewport),
        colorScheme:
          values.theme === undefined
            ? undefined
            : ColorSchemeSchema.parse(values.theme),
        ttlSeconds: values.ttl === undefined ? undefined : parseTtl(values.ttl),
        recordVideo: values["record-video"],
      });
      printOut(session, values.json, session.id);
      return;
    }
    case "list": {
      const { values } = parseArgs({
        args: rest,
        options: { json: { type: "boolean", default: false } },
      });
      const sessions = await client.sessions.list.query();
      printOut(
        sessions,
        values.json,
        sessions.length === 0
          ? "No active sessions."
          : sessions
              .map(
                (s) =>
                  `${s.id}  mode=${s.mode}  profile=${s.profileName ?? "-"}  agent=${s.agentId ?? "-"}  tabs=${String(s.tabIds.length)}  expires=${s.expiresAt}`,
              )
              .join("\n"),
      );
      return;
    }
    case "revoke": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean", default: false } },
      });
      const sessionId = positionals[0];
      if (sessionId === undefined) {
        throw new Error("Usage: toolkit browser session revoke <sessionId>");
      }
      const revoked = await client.sessions.revoke.mutate({ sessionId });
      printOut(
        { sessionId, revoked },
        values.json,
        revoked ? `Revoked ${sessionId}` : `Session ${sessionId} not found`,
      );
      return;
    }
    default: {
      throw new Error(`Unknown session action "${action}"`);
    }
  }
}

export async function handleProfileSubcommand(args: string[]): Promise<void> {
  const action = args[0] ?? "list";
  const rest = args.slice(1);
  const client = await getBrowserClient();

  switch (action) {
    case "list": {
      const { values } = parseArgs({
        args: rest,
        options: { json: { type: "boolean", default: false } },
      });
      const profiles = await client.profiles.list.query();
      printOut(
        profiles,
        values.json,
        profiles.length === 0
          ? "No profiles."
          : profiles
              .map(
                (p) =>
                  `${p.name}  running=${String(p.running)}  headed=${String(p.headed)}  tabs=${String(p.tabCount)}  ext=${p.extensionsLoaded.join(",") || "-"}`,
              )
              .join("\n"),
      );
      return;
    }
    case "create": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean", default: false } },
      });
      const name = positionals[0];
      if (name === undefined) {
        throw new Error("Usage: toolkit browser profile create <name>");
      }
      const profile = await client.profiles.create.mutate({ name });
      printOut(profile, values.json, `Created profile ${profile.name}`);
      return;
    }
    case "start": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          headed: { type: "boolean", default: false },
          "no-extensions": { type: "boolean", default: false },
          "no-humanize": { type: "boolean", default: false },
          viewport: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      const name = positionals[0];
      if (name === undefined) {
        throw new Error("Usage: toolkit browser profile start <name>");
      }
      const session = await client.profiles.start.mutate({
        name,
        headed: values.headed,
        extensions: !values["no-extensions"],
        humanize: !values["no-humanize"],
        viewport: parseViewport(values.viewport),
      });
      printOut(session, values.json, session.id);
      return;
    }
    case "stop": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean", default: false } },
      });
      const name = positionals[0];
      if (name === undefined) {
        throw new Error("Usage: toolkit browser profile stop <name>");
      }
      const stopped = await client.profiles.stop.mutate({ name });
      printOut(
        { name, stopped },
        values.json,
        stopped ? `Stopped profile ${name}` : `Profile ${name} was not running`,
      );
      return;
    }
    default: {
      throw new Error(`Unknown profile action "${action}"`);
    }
  }
}
