import type { Database } from "#infrastructure/database.ts";

export type IssueStub = {
  readonly number: number;
  readonly title: string;
  readonly updatedAt: Date;
  readonly team: { readonly key: string };
  readonly state: { readonly name: string };
};

export type ForumStub = {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly lastActivityAt: Date;
};

export type IssueRelationsResult = {
  readonly relationsFrom: readonly {
    readonly type: string;
    readonly to: IssueStub;
  }[];
  readonly relationsTo: readonly {
    readonly type: string;
    readonly from: IssueStub;
  }[];
};

export type MentionsStore = {
  readonly findIssueRelations: (
    teamKey: string,
    number: number,
  ) => Promise<IssueRelationsResult | null>;
  readonly findIssueCandidates: (
    tokens: readonly string[],
    limit: number,
  ) => Promise<readonly (IssueStub & { readonly description: string })[]>;
  readonly findCommentCandidates: (
    tokens: readonly string[],
    limit: number,
  ) => Promise<readonly { readonly body: string; readonly issue: IssueStub }[]>;
  readonly findForumIssueLinks: (
    teamKey: string,
    number: number,
    limit: number,
  ) => Promise<readonly ForumStub[]>;
  readonly findForumPostCandidates: (
    tokens: readonly string[],
    limit: number,
  ) => Promise<
    readonly (ForumStub & {
      readonly body: string;
      readonly resolutionNote: string | null;
    })[]
  >;
  readonly findForumReplyCandidates: (
    tokens: readonly string[],
    limit: number,
  ) => Promise<readonly { readonly body: string; readonly post: ForumStub }[]>;
};

const ISSUE_STUB_SELECT = {
  number: true,
  title: true,
  updatedAt: true,
  team: { select: { key: true } },
  state: { select: { name: true } },
} as const;

const FORUM_STUB_SELECT = {
  number: true,
  title: true,
  state: true,
  lastActivityAt: true,
} as const;

export function createPrismaMentionsStore(database: Database): MentionsStore {
  return {
    findIssueRelations: (teamKey, number) =>
      database.issue.findFirst({
        where: { team: { key: teamKey }, number },
        select: {
          relationsFrom: {
            select: { type: true, to: { select: ISSUE_STUB_SELECT } },
          },
          relationsTo: {
            select: { type: true, from: { select: ISSUE_STUB_SELECT } },
          },
        },
      }),
    findIssueCandidates: (tokens, limit) =>
      tokens.length === 0
        ? Promise.resolve([])
        : database.issue.findMany({
            where: {
              OR: tokens.flatMap((token) => [
                { title: { contains: token, mode: "insensitive" as const } },
                {
                  description: {
                    contains: token,
                    mode: "insensitive" as const,
                  },
                },
              ]),
            },
            select: { ...ISSUE_STUB_SELECT, description: true },
            orderBy: { updatedAt: "desc" },
            take: limit,
          }),
    findCommentCandidates: (tokens, limit) =>
      tokens.length === 0
        ? Promise.resolve([])
        : database.comment.findMany({
            where: {
              OR: tokens.map((token) => ({
                body: { contains: token, mode: "insensitive" as const },
              })),
            },
            select: { body: true, issue: { select: ISSUE_STUB_SELECT } },
            orderBy: { createdAt: "desc" },
            take: limit,
          }),
    findForumIssueLinks: async (teamKey, number, limit) => {
      const rows = await database.forumIssueLink.findMany({
        where: { issue: { team: { key: teamKey }, number } },
        select: { post: { select: FORUM_STUB_SELECT } },
        take: limit,
      });
      return rows.map((row) => row.post);
    },
    findForumPostCandidates: (tokens, limit) =>
      tokens.length === 0
        ? Promise.resolve([])
        : database.forumPost.findMany({
            where: {
              OR: tokens.flatMap((token) => [
                { title: { contains: token, mode: "insensitive" as const } },
                { body: { contains: token, mode: "insensitive" as const } },
                {
                  resolutionNote: {
                    contains: token,
                    mode: "insensitive" as const,
                  },
                },
              ]),
            },
            select: {
              ...FORUM_STUB_SELECT,
              body: true,
              resolutionNote: true,
            },
            orderBy: { lastActivityAt: "desc" },
            take: limit,
          }),
    findForumReplyCandidates: (tokens, limit) =>
      tokens.length === 0
        ? Promise.resolve([])
        : database.forumReply.findMany({
            where: {
              deletedAt: null,
              OR: tokens.map((token) => ({
                body: { contains: token, mode: "insensitive" as const },
              })),
            },
            select: { body: true, post: { select: FORUM_STUB_SELECT } },
            orderBy: { createdAt: "desc" },
            take: limit,
          }),
  };
}
