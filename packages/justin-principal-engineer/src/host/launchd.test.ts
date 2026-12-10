import { describe, expect, test } from "vitest";

import { renderLaunchAgent } from "#src/host/launchd.ts";

describe("renderLaunchAgent", () => {
  test("runs one reconcile every minute without KeepAlive", () => {
    const plist = renderLaunchAgent({
      bun: "/opt/homebrew/bin/bun",
      cli: "/Users/test/repo/packages/justin-principal-engineer/src/cli.ts",
      checkout: "/Users/test/repo",
      path: "/opt/homebrew/bin:/usr/bin",
      woodpeckerTokenReference: "op://Automation/Woodpecker/credential",
      woodpeckerBaseUrl: "https://woodpecker.sjer.red",
      woodpeckerRepoId: 1,
      pinchtabConfigPath:
        "/Users/test/Library/Application Support/pinchtab/config.json",
      stdout: "/tmp/stdout.log",
      stderr: "/tmp/stderr.log",
    });
    expect(plist).toContain("<key>StartInterval</key>");
    expect(plist).toContain("<integer>60</integer>");
    expect(plist).not.toContain("KeepAlive");
    expect(plist).not.toContain("LINEAR_API_KEY");
    expect(plist).toContain(
      "<string>/Users/test/repo/scripts/onepassword/with-service-account.sh</string>",
    );
    expect(plist).toContain("<string>op</string>");
    expect(plist).toContain(
      "WOODPECKER_TOKEN=op://Automation/Woodpecker/credential",
    );
    expect(plist).toContain("WOODPECKER_URL=https://woodpecker.sjer.red");
    expect(plist).toContain("WOODPECKER_REPO_ID=1");
    expect(plist).toContain(
      "PINCHTAB_CONFIG=/Users/test/Library/Application Support/pinchtab/config.json",
    );
    expect(plist).toContain(
      "<key>FEATURE_FLAGS_MODE</key>\n    <string>flags</string>",
    );
    expect(plist).toContain(
      "<key>FLAGS_URL</key>\n    <string>https://flags.tailnet-1a49.ts.net</string>",
    );
    expect(plist).toContain(
      "<key>FLAGS_DEPLOYMENT</key>\n    <string>justin/prod</string>",
    );
  });
});
