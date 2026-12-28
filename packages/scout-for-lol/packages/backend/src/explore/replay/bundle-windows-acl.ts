import { readdir } from "node:fs/promises";
import path from "node:path";

const SYSTEM_SID = "S-1-5-18";
const ADMINISTRATORS_SID = "S-1-5-32-544";
const SID_PATTERN = /^S-\d-(?:\d+-){1,14}\d+$/u;

let cachedUserSid: string | undefined;

export function currentWindowsUserSid(): string {
  if (cachedUserSid !== undefined) {
    return cachedUserSid;
  }
  const result = Bun.spawnSync(["whoami", "/user", "/fo", "csv", "/nh"], {
    stdout: "pipe",
    stderr: "pipe",
    env: Bun.env,
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `whoami /user failed (exit ${result.exitCode.toString()}): ${result.stderr.toString().trim()}`,
    );
  }
  const line = result.stdout.toString().trim();
  const fields = line.split('","').map((part) => part.replaceAll('"', ""));
  const sid = fields.at(-1)?.trim() ?? "";
  if (!SID_PATTERN.test(sid)) {
    throw new Error(`Unable to parse Windows user SID from whoami output`);
  }
  cachedUserSid = sid;
  return sid;
}

/**
 * Restrict a replay bundle directory or file on Windows to SYSTEM,
 * Administrators, and the current user (removing inherited ACEs).
 */
export function restrictWindowsPathToCurrentUser(
  targetPath: string,
  isDirectory: boolean,
): void {
  const userSid = currentWindowsUserSid();
  const grantSuffix = isDirectory ? "(OI)(CI)F" : "F";
  const result = Bun.spawnSync(
    [
      "icacls",
      targetPath,
      "/inheritance:r",
      "/grant:r",
      `*${SYSTEM_SID}:${grantSuffix}`,
      `*${ADMINISTRATORS_SID}:${grantSuffix}`,
      `*${userSid}:${grantSuffix}`,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: Bun.env,
      windowsHide: true,
    },
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `icacls failed for ${targetPath} (exit ${result.exitCode.toString()}): ${result.stderr.toString().trim() || result.stdout.toString().trim()}`,
    );
  }
}

const ACL_INSPECT_SCRIPT = [
  '$paths = @($env:REPLAY_ACL_PATHS -split "`n" | Where-Object { $_.Length -gt 0 })',
  "$allowed = @($env:REPLAY_ALLOWED_SIDS -split ',')",
  "foreach ($p in $paths) {",
  "  try {",
  "    $acl = Get-Acl -LiteralPath $p",
  "    foreach ($rule in $acl.Access) {",
  "      if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }",
  "      $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value",
  "      if ($allowed -notcontains $sid) {",
  '        Write-Output ("EXPOSE|" + $p + "|" + $sid + "|" + $rule.IdentityReference.Value)',
  "      }",
  "    }",
  "  } catch {",
  '    Write-Output ("ERROR|" + $p + "|" + $_.Exception.Message)',
  "  }",
  "}",
].join("\n");

/**
 * Verify that `dir` and every file inside it grant Allow ACEs only to the
 * current user, SYSTEM, and Administrators. Fails closed if the ACL cannot be
 * read.
 */
export async function windowsBundleAclIssues(
  dir: string,
): Promise<readonly string[]> {
  let userSid: string;
  try {
    userSid = currentWindowsUserSid();
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return [`${dir}: cannot verify Windows ACLs (${detail})`];
  }

  const pathsToCheck = [dir];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile()) {
      pathsToCheck.push(path.join(dir, entry.name));
    }
  }

  const allowedSids = [userSid, SYSTEM_SID, ADMINISTRATORS_SID].join(",");
  const result = Bun.spawnSync(
    [
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      ACL_INSPECT_SCRIPT,
    ],
    {
      env: {
        ...Bun.env,
        REPLAY_ACL_PATHS: pathsToCheck.join("\n"),
        REPLAY_ALLOWED_SIDS: allowedSids,
      },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  if (result.exitCode !== 0) {
    return [
      `${dir}: Windows ACL check failed (exit ${result.exitCode.toString()}): ${result.stderr.toString().trim()}`,
    ];
  }

  const issues: string[] = [];
  for (const line of result.stdout.toString().split(/\r?\n/u)) {
    if (line.startsWith("EXPOSE|")) {
      const [, target = dir, sid = "unknown", identity = "unknown"] =
        line.split("|");
      issues.push(
        `${target} grants Windows ACL access to unexpected principal ${identity} (${sid}); restrict access to the current user`,
      );
    } else if (line.startsWith("ERROR|")) {
      const [, target = dir, detail = "unknown error"] = line.split("|");
      issues.push(`${target}: cannot read Windows ACL (${detail})`);
    }
  }
  return issues;
}
