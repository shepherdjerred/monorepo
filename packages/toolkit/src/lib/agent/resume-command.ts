import path from "node:path";

const RESUME_ARGS: Readonly<
  Record<string, (sessionId: string) => readonly string[]>
> = {
  claude: (id) => ["--resume", id],
  codex: (id) => ["resume", id],
  agy: (id) => ["--resume", id],
  grok: (id) => ["--resume", id],
  muse: (id) => ["resume", id],
  "cursor-agent": (id) => ["--resume", id],
};

export function validSessionId(value: string | undefined): string | null {
  return value !== undefined && /^\w[\w-]*$/u.test(value) ? value : null;
}

export function supportsResume(wrapperName: string): boolean {
  return Object.hasOwn(RESUME_ARGS, wrapperName);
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
    path.join(home, ".local", "share", "agent-bin", wrapperName),
    ...args,
  ];
}
