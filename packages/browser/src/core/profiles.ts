import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import {
  type ProfileInfo,
  ProfileNameSchema,
  type ScopeName,
} from "#contract/schemas.ts";
import { assertAllowedProfile } from "#security/policy.ts";
import type { ManagedSession } from "./types.ts";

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

export async function listProfileInfos(options: {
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

export async function createProfileDir(options: {
  readonly profilesDir: string;
  readonly scope: ScopeName;
  readonly rawName: string;
  readonly profileSessions: ReadonlyMap<string, string>;
  readonly sessions: ReadonlyMap<string, ManagedSession>;
}): Promise<ProfileInfo> {
  const name = ProfileNameSchema.parse(options.rawName);
  assertAllowedProfile(options.scope, name);
  await mkdir(path.join(options.profilesDir, name), { recursive: true });
  const all = await listProfileInfos(options);
  const match = all.find((item) => item.name === name);
  if (match === undefined) throw new Error(`Profile "${name}" was not created`);
  return match;
}
