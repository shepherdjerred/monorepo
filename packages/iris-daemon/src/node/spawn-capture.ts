export type CapturedSpawn = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

async function readStreamUtf8(
  stream: ReadableStream<Uint8Array>,
): Promise<string> {
  const decoder = new TextDecoder("utf-8");
  const parts: string[] = [];
  for await (const chunk of stream) {
    parts.push(decoder.decode(chunk, { stream: true }));
  }
  parts.push(decoder.decode());
  return parts.join("");
}

export async function spawnAndCapture(
  cmd: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: Record<string, string | undefined>;
    readonly stdin?: string;
    readonly timeoutMs?: number;
  } = {},
): Promise<CapturedSpawn> {
  const child = Bun.spawn([...cmd], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.stdin === undefined
      ? {}
      : { stdin: new Blob([options.stdin]) }),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // already exited
      }
    }, options.timeoutMs);
  }
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readStreamUtf8(child.stdout),
      readStreamUtf8(child.stderr),
      child.exited,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function buildFilteredHostEnvBase(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(Bun.env)) {
    if (
      typeof value === "string" &&
      !key.startsWith("LLM_GATEWAY_") &&
      !key.startsWith("PHOTON_")
    ) {
      env[key] = value;
    }
  }
  env["AGENT_KEY"] = "iris:jobs";
  env["AGENT_KIND"] = "agent";
  env["AGENT_NAME"] = "Iris";
  return Object.assign(env, extra);
}
