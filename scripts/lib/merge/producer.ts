import { createHash } from "node:crypto";
import { env as systemEnvironment } from "node:process";
import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";
import type {
  MergeProducer,
  MergeMember,
} from "@shepherdjerred/ops-model/merge.ts";

const REPO = "shepherdjerred/monorepo";
type Publisher = {
  producer: MergeProducer;
  pr: string;
  githubToken: string | undefined;
  headSha?: string | undefined;
};
type Runtime = {
  release: MergeRelease;
  env: Readonly<Record<string, string | undefined>>;
  request: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
};

const HEAD_SYNC_RETRY_DELAYS_MS = [1000, 2000, 3000, 5000] as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Deterministic version 8 UUID. A workflow retry can recover the same receipt
 * even when Hub committed the request just before the connection dropped. */
function requestId(producer: MergeProducer, member: MergeMember) {
  const digest = createHash("sha256")
    .update(JSON.stringify([REPO, producer, member.pr, member.headSha]))
    .digest("hex");
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    "8" + digest.slice(13, 16),
    "a" + digest.slice(17, 20),
    digest.slice(20, 32),
  ].join("-");
}

function numberOf(pr: string) {
  const id = pr.replace(
    /^https:\/\/github\.com\/shepherdjerred\/monorepo\/pull\//u,
    "",
  );
  if (!/^[1-9]\d*$/u.test(id) || !Number.isSafeInteger(Number(id)))
    throw new Error("Invalid monorepo PR");
  return Number(id);
}

async function readMember(
  input: Publisher,
  login: string,
  request: Runtime["request"],
  sleep: (ms: number) => Promise<void> = defaultSleep,
) {
  const pr = numberOf(input.pr);
  if (input.githubToken?.startsWith("ghs_") !== true)
    throw new Error("A producer installation token is required");
  const { producerMember } =
    await import("@shepherdjerred/ops-model/merge-producer.ts");
  for (let attempt = 0; ; attempt++) {
    const response = await request(
      `https://api.github.com/repos/${REPO}/pulls/${String(pr)}`,
      {
        headers: {
          Authorization: `Bearer ${input.githubToken}`,
          "X-GitHub-Api-Version": "2026-03-10",
        },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!response.ok)
      throw new Error(
        `Could not verify producer PR (${String(response.status)})`,
      );
    const member = producerMember(input.producer, login, await response.json());
    if (
      member?.pr === pr &&
      (input.headSha === undefined || member.headSha === input.headSha)
    )
      return member;
    const retryDelay = HEAD_SYNC_RETRY_DELAYS_MS[attempt];
    if (
      retryDelay !== undefined &&
      member?.pr === pr &&
      input.headSha !== undefined
    ) {
      await sleep(retryDelay);
      continue;
    }
    throw new Error(
      "Unexpected bot, branch, head, repository or armed GitHub auto-merge. Check producer authorization.",
    );
  }
}

/** Only a release before exclusive cutover can return false. Once active,
 * missing credentials and ambiguous responses stop here, without gh fallback. */
export async function submitProducer(
  input: Publisher,
  runtime?: Runtime,
): Promise<boolean> {
  // Pin promotion must start and support dry runs before an install.
  // Only the publishing lanes need the workspace's Merge dependencies.
  const { MERGE_RELEASE, MERGE_SUBMIT_ORIGIN } =
    await import("@shepherdjerred/ops-model/merge-release.ts");
  const { producer } = input;
  const { release, env, request, sleep } = runtime ?? {
    release: MERGE_RELEASE,
    env: systemEnvironment,
    request: fetch,
  };
  if (release.stage !== "active") return false;
  const { mergeProducerTokenName, MergeStatusSchema } =
    await import("@shepherdjerred/ops-model/merge.ts");
  const credential = env[mergeProducerTokenName(producer)];
  if (credential === undefined || credential.length < 32)
    throw new Error(`Missing Merge submit credential for ${producer}`);
  const member = await readMember(
    input,
    release.producerLogins[producer],
    request,
    sleep,
  );
  const key = requestId(producer, member);
  const response = await request(
    MERGE_SUBMIT_ORIGIN + "/api/merge/internal/v1/submit",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: key,
        mode: "single",
        members: [member],
      }),
    },
  );
  if (!response.ok)
    throw new Error(
      `Merge submission ${key} failed (${String(response.status)})`,
    );
  const receipt = MergeStatusSchema.safeParse(await response.json());
  if (
    !receipt.success ||
    receipt.data.producer !== producer ||
    receipt.data.mode !== "single" ||
    receipt.data.members.length !== 1 ||
    receipt.data.members[0]?.pr !== member.pr ||
    receipt.data.members[0].headSha !== member.headSha
  )
    throw new Error(`Unverified Merge receipt for ${key}`);
  if (receipt.data.needsAction || receipt.data.state === "cancelled")
    throw new Error(`Merge ${receipt.data.id} requires operator action`);
  console.log(`Merge ${receipt.data.id}: ${receipt.data.state}`);
  return true;
}
