/**
 * The only facts about a failed command that may leave the worker when its
 * output could hold credentials or a private registry URL. Each value is fixed
 * text; nothing from stdout or stderr is ever copied into an error.
 */
const FAILURE_SUMMARIES = {
  "disk-full": "no space left on device",
  killed: "killed or out of memory",
  "frozen-lockfile": "frozen lockfile mismatch",
  authentication: "authentication or authorization failure",
  network: "network or registry failure",
  unknown: "unrecognized cause",
} as const;

export type CommandFailureReason = keyof typeof FAILURE_SUMMARIES;

const DISK_FULL_PATTERN =
  /\bENOSPC\b|\bEDQUOT\b|\bNoSpaceLeft\b|no space left on device|out of disk ?space|disk quota exceeded/i;

/**
 * Network and registry signatures, including Bun's own forms:
 * `GET <url> - 503` and `ConnectionRefused downloading package manifest`.
 * The HTTP part mirrors scripts/lib/transient.ts by hand because that package
 * has no exports. A bare 5xx number is excluded: stack traces contain line
 * numbers.
 */
const NETWORK_PATTERN =
  /\bHTTP(?:\/\d(?:\.\d)?)?\s+(?:429|5\d\d)\b|\b(?:GET|HEAD) \S+ - (?:429|5\d\d)\b|returned error: (?:429|5\d\d)\b|\b(?:ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ETIMEDOUT)\b|\b(?:ConnectionRefused|ConnectionClosed|ConnectionResetByPeer|FailedToOpenSocket|Timeout) downloading\b|connection reset|connection refused|connection timed out|could not resolve host|temporary failure in name resolution|Fail extracting tarball|failed to download/i;

// The first match wins.
const FAILURE_PATTERNS: readonly (readonly [CommandFailureReason, RegExp])[] = [
  [
    "killed",
    /\bENOMEM\b|cannot allocate memory|JavaScript heap out of memory|\bout of memory\b|\boom-kill/i,
  ],
  ["frozen-lockfile", /lockfile is frozen|frozen lockfile/i],
  [
    "authentication",
    /\bHTTP(?:\/\d(?:\.\d)?)?\s+40[13]\b|\b(?:GET|HEAD) \S+ - 40[13]\b|returned error: 40[13]\b|\b401 Unauthorized\b|\b403 Forbidden\b|authentication failed|could not read (?:Username|Password)|permission denied \(publickey/i,
  ],
  ["network", NETWORK_PATTERN],
];

// 128 + SIGKILL (the kernel's out-of-memory killer) and 128 + SIGTERM.
const KILLED_EXIT_CODES = new Set([137, 143]);

export function classifyCommandFailure(result: {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}): CommandFailureReason {
  const output = `${result.stderr}\n${result.stdout}`;
  // A full disk also breaks tarball extraction, so recognize it before the
  // retryable network signatures.
  if (DISK_FULL_PATTERN.test(output)) return "disk-full";
  if (KILLED_EXIT_CODES.has(result.exitCode)) return "killed";
  return (
    FAILURE_PATTERNS.find(([, pattern]) => pattern.test(output))?.[0] ??
    "unknown"
  );
}

/** A failed command described only by its label, exit code and fixed reason. */
export class ClassifiedCommandError extends Error {
  override readonly name = "ClassifiedCommandError";
  readonly summary: string;

  constructor(
    label: string,
    exitCode: number,
    readonly reason: CommandFailureReason,
  ) {
    const summary = FAILURE_SUMMARIES[reason];
    super(`${label} failed with exit ${String(exitCode)}: ${summary}.`);
    this.summary = summary;
  }
}

/** Whether retrying the same command shortly could plausibly succeed. */
export function isTransientCommandError(error: unknown): boolean {
  if (error instanceof ClassifiedCommandError)
    return error.reason === "network";
  const text =
    error instanceof Error
      ? `${error.message}\n${error.stack ?? ""}`
      : String(error);
  return !DISK_FULL_PATTERN.test(text) && NETWORK_PATTERN.test(text);
}

type RedactedCommandFailureCategory =
  | "authentication-or-authorization"
  | "network"
  | "protected-branch-policy"
  | "remote-lease-rejected"
  | "repository-not-found"
  | "unknown";

/**
 * Preserve the useful class of a redacted GitHub push failure without
 * returning remote output, which can contain credentials or repository data.
 * The categories deliberately describe only signals Git emits consistently;
 * ambiguous output remains `unknown` instead of being guessed.
 */
export function classifyRedactedCommandFailure(
  operation: string,
  output: string,
): RedactedCommandFailureCategory | "redacted" {
  if (operation !== "branch-push") {
    return "redacted";
  }
  if (
    /authentication failed|could not read username|permission denied|\b403\b|access denied/i.test(
      output,
    )
  ) {
    return "authentication-or-authorization";
  }
  if (
    /gh006|protected branch|hook declined|required status checks|branch policy/i.test(
      output,
    )
  ) {
    return "protected-branch-policy";
  }
  if (/repository not found|does not exist/i.test(output)) {
    return "repository-not-found";
  }
  if (
    /could not resolve host|connection timed out|network is unreachable|connection reset|connection refused|temporary failure in name resolution/i.test(
      output,
    )
  ) {
    return "network";
  }
  return /stale info|non-fast-forward/i.test(output)
    ? "remote-lease-rejected"
    : "unknown";
}
