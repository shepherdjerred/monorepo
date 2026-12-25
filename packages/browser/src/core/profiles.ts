import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import {
  type ProfileInfo,
  ProfileNameSchema,
  type ScopeName,
} from "#contract/schemas.ts";
import type { ProfileDetail } from "#contract/accessibility-schemas.ts";
import {
  assertAllowedProfile,
  assertScopeCapability,
  type BrowserCapability,
  isTemporaryProfileName,
} from "#security/policy.ts";
import type { SessionPool } from "./session-pool.ts";
import {
  fileErrorCode,
  inspectPath,
  isProfileDirHeld,
  profileMissing,
} from "./temporary-profiles.ts";
import { BrowserOperationError, type ManagedSession } from "./types.ts";

function buildProfileInfo(
  profilesDir: string,
  name: string,
  session: ManagedSession | undefined,
): ProfileInfo {
  return {
    name,
    path: path.join(profilesDir, name),
    running: session !== undefined,
    headed: session?.headed ?? false,
    sessionId: session?.id ?? null,
    extensionsLoaded:
      session === undefined ? [] : [...session.extensionsLoaded],
    tabCount: session?.tabIds.size ?? 0,
    lastActiveAt:
      session === undefined
        ? null
        : new Date(session.lastActiveAt).toISOString(),
  };
}

function isProfileAccessible(scope: ScopeName, name: string): boolean {
  if (!ProfileNameSchema.safeParse(name).success) return false;
  try {
    assertAllowedProfile(scope, name);
    return true;
  } catch {
    return false;
  }
}

async function listProfileInfos(options: {
  readonly profilesDir: string;
  readonly scope: ScopeName;
  readonly profileSessions: ReadonlyMap<string, string>;
  readonly sessions: ReadonlyMap<string, ManagedSession>;
}): Promise<ProfileInfo[]> {
  await mkdir(options.profilesDir, { recursive: true });
  let entries: string[];
  try {
    entries = await readdir(options.profilesDir);
  } catch {
    entries = [];
  }

  const names = new Set<string>([
    ...entries,
    ...options.profileSessions.keys(),
  ]);
  const profiles: ProfileInfo[] = [];
  for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
    if (!isProfileAccessible(options.scope, name)) continue;
    const sessionId = options.profileSessions.get(name);
    const session =
      sessionId === undefined ? undefined : options.sessions.get(sessionId);
    profiles.push(buildProfileInfo(options.profilesDir, name, session));
  }
  return profiles;
}

async function inspectAfterFailure(
  target: string,
): Promise<"missing" | "directory" | "other" | "unknown"> {
  try {
    return await inspectPath(target);
  } catch {
    return "unknown";
  }
}

export type CreatedProfile = ProfileInfo & {
  /** False when the profile already existed and was left as it was. */
  readonly created: boolean;
};

function creationRejected(
  code: "profile_exists" | "profile_unsafe",
  message: string,
): BrowserOperationError {
  return new BrowserOperationError({
    code,
    status: 409,
    message,
    details: { outcome: "rejected" },
  });
}

/**
 * Creates a profile directory. A 4xx error, or `outcome: "rejected"`, means
 * nothing was created; `outcome: "uncertain"` means the caller must read the
 * profile back.
 */
async function createProfileDir(options: {
  readonly profilesDir: string;
  readonly scope: ScopeName;
  readonly rawName: string;
  readonly exclusive: boolean;
  readonly session: ManagedSession | undefined;
}): Promise<CreatedProfile> {
  const name = ProfileNameSchema.parse(options.rawName);
  assertAllowedProfile(options.scope, name);
  const target = path.join(options.profilesDir, name);
  let created = true;
  try {
    await mkdir(options.profilesDir, { recursive: true });
    await mkdir(target);
  } catch (error) {
    const found = await inspectAfterFailure(target);
    if (fileErrorCode(error) !== "EEXIST") {
      throw new BrowserOperationError({
        code: "profile_create_failed",
        status: 500,
        message: `Profile "${name}" could not be created (${fileErrorCode(error) ?? "unknown error"})`,
        details: { outcome: found === "missing" ? "rejected" : "uncertain" },
        cause: error,
      });
    }
    // An anonymous profile must start empty, so an existing one is refused.
    if (options.exclusive || isTemporaryProfileName(name)) {
      throw creationRejected(
        "profile_exists",
        `Profile "${name}" already exists`,
      );
    }
    if (found !== "directory") {
      throw creationRejected(
        "profile_unsafe",
        `Profile "${name}" is not a plain directory`,
      );
    }
    created = false;
  }
  return {
    ...buildProfileInfo(options.profilesDir, name, options.session),
    created,
  };
}

/** Reads one profile without following a symlink; missing is a 404. */
async function readProfileDetail(options: {
  readonly profilesDir: string;
  readonly scope: ScopeName;
  readonly rawName: string;
  readonly session: ManagedSession | undefined;
  readonly state: ProfileDetail["state"];
}): Promise<ProfileDetail> {
  const name = ProfileNameSchema.parse(options.rawName);
  assertAllowedProfile(options.scope, name);
  const target = path.join(options.profilesDir, name);
  if ((await inspectPath(target)) === "missing") throw profileMissing(name);
  const { path: _path, ...info } = buildProfileInfo(
    options.profilesDir,
    name,
    options.session,
  );
  return {
    ...info,
    id: name,
    // A profile that is still closing counts as running: its files are in use.
    running: options.state !== "stopped" && options.state !== "deleting",
    state: options.state,
    locked: options.state === "stopped" && (await isProfileDirHeld(target)),
  };
}

/** The profiles under one directory, as each scope may see and change them. */
export class ProfileStore {
  constructor(
    private readonly options: {
      readonly profilesDir: string;
      readonly pool: SessionPool;
      readonly capabilityOverrides:
        | Readonly<Partial<Record<BrowserCapability, boolean>>>
        | undefined;
    },
  ) {}

  list(scope: ScopeName): Promise<ProfileInfo[]> {
    const { profilesDir, pool } = this.options;
    return listProfileInfos({
      profilesDir,
      scope,
      profileSessions: pool.profileSessions,
      sessions: pool.sessions,
    });
  }

  create(
    scope: ScopeName,
    rawName: string,
    exclusive = false,
  ): Promise<CreatedProfile> {
    const { profilesDir, pool, capabilityOverrides } = this.options;
    assertScopeCapability(scope, "browse", capabilityOverrides);
    return createProfileDir({
      profilesDir,
      scope,
      rawName,
      exclusive,
      session: pool.profileSession(rawName),
    });
  }

  read(scope: ScopeName, rawName: string): Promise<ProfileDetail> {
    const { profilesDir, pool } = this.options;
    return readProfileDetail({
      profilesDir,
      scope,
      rawName,
      session: pool.profileSession(rawName),
      state: pool.profileState(rawName),
    });
  }

  async deleteTemporary(
    scope: ScopeName,
    rawName: string,
  ): Promise<{ deleted: true }> {
    assertScopeCapability(
      scope,
      "deleteTemporaryProfile",
      this.options.capabilityOverrides,
    );
    const name = ProfileNameSchema.parse(rawName);
    assertAllowedProfile(scope, name);
    await this.options.pool.deleteTemporaryProfile(name);
    return { deleted: true };
  }
}
