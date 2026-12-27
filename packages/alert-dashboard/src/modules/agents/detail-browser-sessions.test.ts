import type { FleetOverview } from "@shepherdjerred/browser/fleet-contract";
import { describe, expect, it } from "vitest";

import { selectAgentBrowserSessions } from "./detail-browser-sessions.tsx";

const BASE_AGENT = {
  key: "antigravity:session-1",
  worktree: "/Users/jerred/.herdr/worktrees/monorepo/demo",
};

const FLEET: FleetOverview = {
  generatedAt: "2026-12-27T05:00:00.000Z",
  recentEvents: [],
  hosts: [
    {
      host: "macbook",
      kind: "workstation",
      platform: "darwin/arm64",
      online: true,
      stale: false,
      chromiumVersion: "156.0.8078.4",
      sharedPoolRunning: true,
      extensions: [],
      profiles: [],
      lastSeenAt: "2026-12-27T05:00:00.000Z",
      sessions: [
        {
          id: "ses_by_agent",
          agentId: "antigravity:session-1",
          worktree: null,
          scope: "local",
          engine: "chromium",
          mode: "ephemeral-pool",
          profileName: null,
          headed: false,
          extensionsLoaded: [],
          tabIds: ["tab_1"],
          createdAt: "2026-12-27T04:55:00.000Z",
          lastActiveAt: "2026-12-27T04:59:00.000Z",
          expiresAt: "2026-12-27T05:55:00.000Z",
        },
        {
          id: "ses_by_worktree",
          agentId: "ui-verify",
          worktree: "/Users/jerred/.herdr/worktrees/monorepo/demo",
          scope: "local",
          engine: "chromium",
          mode: "ephemeral-pool",
          profileName: null,
          headed: false,
          extensionsLoaded: [],
          tabIds: [],
          createdAt: "2026-12-27T04:55:00.000Z",
          lastActiveAt: "2026-12-27T04:59:00.000Z",
          expiresAt: "2026-12-27T05:55:00.000Z",
        },
        {
          id: "ses_other",
          agentId: "other-agent",
          worktree: "/Users/jerred/other",
          scope: "local",
          engine: "chromium",
          mode: "ephemeral-pool",
          profileName: null,
          headed: false,
          extensionsLoaded: [],
          tabIds: ["tab_other"],
          createdAt: "2026-12-27T04:55:00.000Z",
          lastActiveAt: "2026-12-27T04:59:00.000Z",
          expiresAt: "2026-12-27T05:55:00.000Z",
        },
      ],
      tabs: [
        {
          id: "tab_1",
          sessionId: "ses_by_agent",
          profileName: null,
          url: "https://hub.tailnet-1a49.ts.net/browsers",
          title: "Hub",
          activeFrameUrl: null,
          createdAt: "2026-12-27T04:55:00.000Z",
          lastActiveAt: "2026-12-27T04:59:00.000Z",
        },
        {
          id: "tab_other",
          sessionId: "ses_other",
          profileName: null,
          url: "https://example.com/",
          title: "Other",
          activeFrameUrl: null,
          createdAt: "2026-12-27T04:55:00.000Z",
          lastActiveAt: "2026-12-27T04:59:00.000Z",
        },
      ],
    },
  ],
};

describe("selectAgentBrowserSessions", () => {
  it("matches sessions by agentId or worktree and attaches their tabs", () => {
    const matched = selectAgentBrowserSessions(FLEET, BASE_AGENT);
    expect(matched.map((item) => item.session.id)).toEqual([
      "ses_by_agent",
      "ses_by_worktree",
    ]);
    expect(matched[0]?.host).toBe("macbook");
    expect(matched[0]?.tabs.map((tab) => tab.url)).toEqual([
      "https://hub.tailnet-1a49.ts.net/browsers",
    ]);
    expect(matched[1]?.tabs).toEqual([]);
  });
});
