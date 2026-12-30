import {
  queryMentionsFromTexts,
  type EntityMentions,
  type UpstreamBacklinksOptions,
} from "./index.ts";

type PipelineMentionsDb = {
  readonly build: {
    readonly findMany: (args: {
      where: { serviceId: string };
      orderBy: [{ createdAt: "desc" }, { id: "desc" }];
      take: number;
      select: { sourceRevision: true; qualificationReason: true };
    }) => Promise<
      readonly {
        readonly sourceRevision: string;
        readonly qualificationReason: string | null;
      }[]
    >;
  };
  readonly deployment: {
    readonly findMany: (args: {
      where: { serviceId: string };
      orderBy: [{ createdAt: "desc" }, { id: "desc" }];
      take: number;
      select: {
        message: true;
        approval: { select: { reason: true; overrideReason: true } };
        recoveryIntents: {
          select: { reason: true; message: true };
          take: number;
        };
        evidence: { select: { summary: true; url: true }; take: number };
      };
    }) => Promise<
      readonly {
        readonly message: string | null;
        readonly approval: {
          readonly reason: string | null;
          readonly overrideReason: string | null;
        } | null;
        readonly recoveryIntents: readonly {
          readonly reason: string;
          readonly message: string | null;
        }[];
        readonly evidence: readonly {
          readonly summary: string;
          readonly url: string | null;
        }[];
      }[]
    >;
  };
  readonly sourceCommit: {
    readonly findMany: (args: {
      where: { sourceRevision: { in: string[] } };
      select: { title: true };
    }) => Promise<readonly { readonly title: string | null }[]>;
  };
};

/**
 * Reads recent build, commit, and deployment notes for a Delivery service and
 * fans out bounded read-time `localOnly=1` backlink queries.
 */
export async function readDeliveryPipelineMentions(
  database: PipelineMentionsDb,
  serviceId: string,
  options: UpstreamBacklinksOptions,
): Promise<EntityMentions> {
  const orderBy: [{ createdAt: "desc" }, { id: "desc" }] = [
    { createdAt: "desc" },
    { id: "desc" },
  ];
  const [builds, deployments] = await Promise.all([
    database.build.findMany({
      where: { serviceId },
      orderBy,
      take: 20,
      select: { sourceRevision: true, qualificationReason: true },
    }),
    database.deployment.findMany({
      where: { serviceId },
      orderBy,
      take: 20,
      select: {
        message: true,
        approval: { select: { reason: true, overrideReason: true } },
        recoveryIntents: { select: { reason: true, message: true }, take: 5 },
        evidence: { select: { summary: true, url: true }, take: 5 },
      },
    }),
  ]);
  const shas = [...new Set(builds.map((row) => row.sourceRevision))];
  const commits =
    shas.length === 0
      ? []
      : await database.sourceCommit.findMany({
          where: { sourceRevision: { in: shas } },
          select: { title: true },
        });
  return queryMentionsFromTexts({
    commitTitles: commits.map((row) => row.title),
    texts: [
      ...builds.map((row) => row.qualificationReason),
      ...deployments.flatMap((row) => [
        row.message,
        row.approval?.reason,
        row.approval?.overrideReason,
        ...row.recoveryIntents.flatMap((intent) => [
          intent.reason,
          intent.message,
        ]),
        ...row.evidence.flatMap((entry) => [entry.summary, entry.url]),
      ]),
    ],
    ...options,
  });
}
