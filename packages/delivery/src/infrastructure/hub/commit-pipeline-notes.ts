import type { CommitPipelineNote } from "#shared/hub/commit-release-contract.ts";
import { CiRunSchema } from "#shared/hub/integration-contract.ts";
import { commitTitle } from "./source-commit.ts";

type SnapshotReader = {
  integrationSnapshot: {
    findMany: (args: {
      where: { source: string; key: { in: string[] } };
    }) => Promise<readonly { key: string; payload: unknown }[]>;
  };
};

const StoredPipelineSchema = CiRunSchema.pick({
  number: true,
  author: true,
  message: true,
});

/**
 * For each commit whose record holds no title or no author (it predates
 * capture, or no build of it has been qualified since), what Woodpecker's
 * stored pipeline of one of its builds says. A commit with nothing stored
 * has no entry.
 */
export async function pipelineNotes(
  database: SnapshotReader,
  builds: readonly {
    sourceRevision: string;
    repositoryId: number | null;
    pipelineNumber: number | null;
  }[],
  recorded: ReadonlyMap<
    string,
    { title: string | null; author: string | null }
  >,
): Promise<Map<string, CommitPipelineNote>> {
  const keysBySha = new Map<string, string[]>();
  for (const build of builds) {
    const source = recorded.get(build.sourceRevision);
    if (source?.title != null && source.author != null) continue;
    if (build.repositoryId === null || build.pipelineNumber === null) continue;
    const key = `${String(build.repositoryId)}/${String(build.pipelineNumber)}`;
    keysBySha.set(build.sourceRevision, [
      ...(keysBySha.get(build.sourceRevision) ?? []),
      key,
    ]);
  }
  const wanted = [...new Set([...keysBySha.values()].flat())];
  if (wanted.length === 0) return new Map();
  const snapshots = await database.integrationSnapshot.findMany({
    where: {
      source: "woodpecker",
      key: { in: wanted },
    },
  });
  const byKey = new Map(
    snapshots.map(
      (row) => [row.key, StoredPipelineSchema.parse(row.payload)] as const,
    ),
  );
  const notes = new Map<string, CommitPipelineNote>();
  for (const [sha, candidates] of keysBySha) {
    const run = candidates
      .map((key) => byKey.get(key))
      .find((entry) => entry !== undefined);
    if (run === undefined) continue;
    const author = run.author.trim();
    notes.set(sha, {
      number: run.number,
      title: commitTitle(run.message),
      author: author === "" ? null : author,
    });
  }
  return notes;
}

/** The `pipeline` field of a commit status, present only when there is a note. */
export const withPipeline = (note: CommitPipelineNote | undefined) =>
  note === undefined ? {} : { pipeline: note };
