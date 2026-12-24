import type {
  BrowserEvent,
  FleetHostSummary,
} from "@shepherdjerred/browser/fleet-contract";

export type MutableFixtureState = {
  hosts: FleetHostSummary[];
  recentEvents: BrowserEvent[];
};

export function revokeSessionInState(
  state: MutableFixtureState,
  sessionId: string,
): boolean {
  let revoked = false;
  for (const host of state.hosts) {
    const owned =
      host.sessions.some((s) => s.id === sessionId) ||
      host.profiles.some((p) => p.sessionId === sessionId);
    if (!owned) continue;
    revoked = true;
    host.sessions = host.sessions.filter((s) => s.id !== sessionId);
    host.tabs = host.tabs.filter((t) => t.sessionId !== sessionId);
    for (const profile of host.profiles) {
      if (profile.sessionId !== sessionId) continue;
      profile.running = false;
      profile.sessionId = null;
      profile.extensionsLoaded = [];
      profile.tabCount = 0;
    }
  }
  return revoked;
}

export function closeTabInState(
  state: MutableFixtureState,
  tabId: string,
): boolean {
  for (const host of state.hosts) {
    const tab = host.tabs.find((t) => t.id === tabId);
    if (tab === undefined) continue;
    host.tabs = host.tabs.filter((t) => t.id !== tabId);
    for (const session of host.sessions) {
      session.tabIds = session.tabIds.filter((id) => id !== tabId);
    }
    for (const profile of host.profiles) {
      if (profile.sessionId === tab.sessionId) profile.tabCount -= 1;
    }
    return true;
  }
  return false;
}

export function startProfileInState(
  state: MutableFixtureState,
  name: string,
  started: {
    readonly extensionsLoaded: readonly string[];
    readonly startedAt: string;
  },
): void {
  for (const host of state.hosts) {
    for (const profile of host.profiles) {
      if (profile.name !== name || profile.running) continue;
      profile.running = true;
      profile.sessionId = `sess-${name}-started`;
      profile.extensionsLoaded = [...started.extensionsLoaded];
      profile.tabCount = 0;
      profile.lastActiveAt = started.startedAt;
    }
  }
}

export function stopProfileInState(
  state: MutableFixtureState,
  name: string,
): boolean {
  const sessionId = state.hosts
    .flatMap((host) => host.profiles)
    .find((profile) => profile.name === name)?.sessionId;
  return typeof sessionId === "string"
    ? revokeSessionInState(state, sessionId)
    : false;
}
