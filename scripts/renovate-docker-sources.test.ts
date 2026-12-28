import { expect, test } from "vitest";
import { loadRenovateConfig } from "./checks/deps/renovate-config.ts";

test("maps wrapper Docker images in catalog.json to upstream GitHub sourceUrls", async () => {
  const config = await loadRenovateConfig();
  const expectedMappings: readonly (readonly [string, string])[] = [
    ["linuxserver/syncthing", "https://github.com/syncthing/syncthing"],
    ["home-assistant/home-assistant", "https://github.com/home-assistant/core"],
    ["linuxserver/tautulli", "https://github.com/Tautulli/Tautulli"],
    ["linuxserver/bazarr", "https://github.com/morpheus65535/bazarr"],
    ["linuxserver/prowlarr", "https://github.com/Prowlarr/Prowlarr"],
    ["linuxserver/qbittorrent", "https://github.com/qbittorrent/qBittorrent"],
    ["linuxserver/radarr", "https://github.com/Radarr/Radarr"],
    ["linuxserver/sonarr", "https://github.com/Sonarr/Sonarr"],
    ["aquasec/trivy", "https://github.com/aquasecurity/trivy"],
    [
      "woodpeckerci/woodpecker-server",
      "https://github.com/woodpecker-ci/woodpecker",
    ],
    ["woodpeckerci/plugin-git", "https://github.com/woodpecker-ci/plugin-git"],
    [
      "velero/velero-plugin-for-aws",
      "https://github.com/velero-io/velero-plugin-for-aws",
    ],
    ["recyclarr", "https://github.com/recyclarr/recyclarr"],
    ["siderolabs/kubelet", "https://github.com/kubernetes/kubernetes"],
    ["bitnamilegacy/kubectl", "https://github.com/kubernetes/kubernetes"],
    ["chrislusf/seaweedfs", "https://github.com/seaweedfs/seaweedfs"],
    ["temporalio/server", "https://github.com/temporalio/temporal"],
    ["temporalio/ui", "https://github.com/temporalio/ui-server"],
    ["jorenn92/maintainerr", "https://github.com/Maintainerr/Maintainerr"],
    ["kueue/charts/kueue", "https://github.com/kubernetes-sigs/kueue"],
  ];

  for (const [pkg, sourceUrl] of expectedMappings) {
    const rule = config.packageRules.find(
      (candidate) =>
        candidate.matchDatasources?.includes("docker") === true &&
        candidate.matchPackageNames?.includes(pkg) === true &&
        candidate.sourceUrl !== undefined,
    );
    expect(rule?.sourceUrl, pkg).toBe(sourceUrl);
  }
});
