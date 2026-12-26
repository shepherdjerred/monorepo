import type { ArtifactVersion } from "@shepherdjerred/delivery/contract";
import { forumNativeObservation as observer } from "@shepherdjerred/ops-model/forum/native-observation.ts";
import { ForumReleaseIdSchema } from "@shepherdjerred/ops-model/forum-recovery.ts";
import { z } from "zod";
import type { RolloutCommandRunner } from "#lib/worker-deployment-proofs.ts";
import { inspectForumImageConfig } from "./content-delivery-recovery-forum-prior-layers.ts";

const StorageProof = z.strictObject({
  schemaVersion: z.literal(1),
  releaseJournal: z.boolean(),
  historyFiles: z.int(),
  historyChanged: z.int(),
});

/** Read-only: compares what the serving release packages with what it stores. */
export const FORUM_STORAGE_PROOF = String.raw`
$files = '/var/lib/storm-forum/';
$source = '/opt/storm-forum/assets/history';
if (!is_dir($files . '.release-journals')) { throw new RuntimeException('Forum release journals are unavailable.'); }
$count = 0;
$changed = 0;
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($source, FilesystemIterator::SKIP_DOTS)) as $file) {
    $path = $file->getPathname();
    $stored = $files . 'data/storm-history' . substr($path, strlen($source));
    $count++;
    if (!is_file($stored) || hash_file('sha256', $stored) !== hash_file('sha256', $path)) { $changed++; }
}
echo json_encode(['schemaVersion' => 1, 'releaseJournal' => file_exists($files . '.release-journals/' . $argv[1] . '.json'), 'historyFiles' => $count, 'historyChanged' => $changed], JSON_THROW_ON_ERROR);
`;

/**
 * Proves from live storage that a reaped release Job never reached its release
 * process. A release writes its journal before it enters maintenance or
 * migrates, so an absent journal rules both out. Assembly's only persistent
 * writes are the packaged history, compared here with the serving release's
 * own copy, and the placeholder in XenForo's `data/`.
 */
export async function requireForumReleaseNeverStarted(
  release: { image: ArtifactVersion; releaseId: string },
  serving: { context: string; namespace: string; pod: string },
  command: RolloutCommandRunner,
): Promise<void> {
  // The label certifies that this image journals its release.
  await inspectForumImageConfig(release.image, command);
  const result = await command([
    "kubectl",
    "--context",
    serving.context,
    "--request-timeout=15s",
    "--namespace",
    serving.namespace,
    "exec",
    serving.pod,
    "--container",
    observer.container,
    "--",
    "php",
    "-r",
    FORUM_STORAGE_PROOF,
    ForumReleaseIdSchema.parse(release.releaseId),
  ]);
  const proof = StorageProof.parse(JSON.parse(result.stdout));
  if (proof.releaseJournal)
    throw new Error(
      "Forum candidate release wrote its journal; it may have entered maintenance or migration",
    );
  if (proof.historyFiles === 0 || proof.historyChanged > 0)
    throw new Error(
      "Forum stored history differs from the history the serving release packages",
    );
}
