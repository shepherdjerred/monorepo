import path from "node:path";

const RESUME_ARGS: Readonly<
  Record<string, (sessionId: string) => readonly string[]>
> = {
  claude: (id) => ["--resume", id],
  codex: (id) => ["resume", id],
  agy: (id) => ["--resume", id],
  grok: (id) => ["--resume", id],
  muse: (id) => ["resume", id],
};

export function validSessionId(value: string | undefined): string | null {
  return value !== undefined && /^\w[\w-]*$/u.test(value) ? value : null;
}

export function supportsResume(wrapperName: string): boolean {
  return Object.hasOwn(RESUME_ARGS, wrapperName);
}

const NON_INTERACTIVE_COMMANDS = new Set([
  "exec",
  "review",
  "login",
  "logout",
  "update",
  "mcp",
  "app-server",
  "doctor",
  "config",
  "completion",
  "version",
]);
const NON_INTERACTIVE_FLAGS = new Set([
  "-p",
  "--print",
  "-h",
  "--help",
  "-v",
  "-V",
  "--version",
]);

/** One-shot or administrative launches have no conversation worth resuming. */
export function isInteractiveLaunch(args: readonly string[]): boolean {
  const first = args[0];
  if (first !== undefined && NON_INTERACTIVE_COMMANDS.has(first)) return false;
  return !args.some((arg) => NON_INTERACTIVE_FLAGS.has(arg));
}

function flagSessionId(
  wrapperName: string,
  arg: string,
  next: string | undefined,
): string | null {
  if (
    arg === "--resume" ||
    arg === "-r" ||
    (wrapperName === "agy" && arg === "--conversation")
  ) {
    return validSessionId(next);
  }
  if (arg.startsWith("--resume=")) {
    return validSessionId(arg.slice("--resume=".length));
  }
  if (wrapperName === "agy" && arg.startsWith("--conversation=")) {
    return validSessionId(arg.slice("--conversation=".length));
  }
  return null;
}

/** The conversation id a launch line names, e.g. `--resume <id>` or `resume <id>`. */
export function explicitSessionId(
  wrapperName: string,
  args: readonly string[],
): string | null {
  if (wrapperName === "codex" || wrapperName === "muse") {
    // The wrapper puts default flags (`--no-daemon -c …`) before the verb.
    const verb = args.indexOf("resume");
    return verb === -1 ? null : validSessionId(args[verb + 1]);
  }
  for (const [index, arg] of args.entries()) {
    const id = flagSessionId(wrapperName, arg, args[index + 1]);
    if (id !== null) return id;
  }
  return null;
}

/** Recover through the platform's installed wrapper, including safe mode. */
export function resumeArgv(
  wrapperName: string,
  sessionId: string,
  home: string,
  windows?: { readonly safeMode: boolean },
): string[] | null {
  if (!supportsResume(wrapperName) || validSessionId(sessionId) === null) {
    return null;
  }
  const build = RESUME_ARGS[wrapperName];
  if (build === undefined) return null;
  const args = build(sessionId);
  if (windows !== undefined) {
    // Every token is fixed by RESUME_ARGS or validated as a session ID above.
    const command = [
      ...(windows.safeMode ? ["agent-safe"] : []),
      wrapperName,
      ...args.slice(0, -1),
      `'${sessionId}'`,
    ].join(" ");
    return [
      "pwsh.exe",
      "-NoLogo",
      "-Command",
      `${command}; exit $LASTEXITCODE`,
    ];
  }
  return [
    path.posix.join(home, ".local", "share", "agent-bin", wrapperName),
    ...args,
  ];
}
