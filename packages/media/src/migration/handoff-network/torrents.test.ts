import { expect, test } from "vitest";
import protocol from "#integrations/fixtures/qbittorrent-5.2.4.json";
import { normalizeTorrentObservation } from "#migration/capture/torrent-capture.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { syntheticTorrentObservation } from "./test-fixture.ts";
import { torrentIdentity } from "./torrents.ts";

test("v1, v2 and hybrid stable handoff identity excludes evolving seed counters but binds complete hashes and effective policy", () => {
  for (const upload of protocol.uploads) {
    const observation = syntheticTorrentObservation(upload);
    const record = normalizeTorrentObservation(observation);
    const later = normalizeTorrentObservation({
      ...observation,
      seeding_time: 100,
      ratio: { kind: "finite", value: 2 },
    });
    if (record.kind !== "torrent" || later.kind !== "torrent")
      throw new Error("Expected torrent normalization");
    expect(snapshotHash(record)).not.toBe(snapshotHash(later));
    expect(snapshotHash(torrentIdentity(record))).toBe(
      snapshotHash(torrentIdentity(later)),
    );
    for (const changed of [
      { ...later, effectiveSeedingTimeLimitMinutes: 999 },
      { ...later, wireId: "b".repeat(40) },
      { ...later, infoHashV2: "c".repeat(64) },
      { ...later, savePath: "/different" },
    ])
      expect(snapshotHash(torrentIdentity(changed))).not.toBe(
        snapshotHash(torrentIdentity(record)),
      );
  }
});
