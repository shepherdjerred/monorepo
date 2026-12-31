import { z } from "zod";

/**
 * XenForo REST client for The Storm's forum (https://docs.xenforo.com/api).
 *
 * The API key is a user key, so XenForo applies that account's permissions.
 * The base URL is a constant and redirects are refused, so the key is only ever
 * sent to this one origin.
 */

export const STORM_FORUM_URL = "https://ts-mc.net";

const REQUEST_TIMEOUT_MS = 30_000;

const Id = z.number().int().positive();

const NodeSchema = z.object({
  node_id: Id,
  title: z.string(),
  node_name: z.string().nullish(),
  description: z.string().nullish(),
  node_type_id: z.string(),
  parent_node_id: z.number().int().nonnegative(),
});

const ThreadSchema = z.object({
  thread_id: Id,
  node_id: Id,
  title: z.string(),
  username: z.string(),
  reply_count: z.number().int().nonnegative(),
  post_date: z.number().int(),
  last_post_date: z.number().int(),
  first_post_id: Id,
  sticky: z.boolean(),
  discussion_open: z.boolean(),
  view_url: z.url(),
});

const PostSchema = z.object({
  post_id: Id,
  thread_id: Id,
  username: z.string(),
  post_date: z.number().int(),
  last_edit_date: z.number().int().nullish(),
  message: z.string(),
  view_url: z.url(),
});

const PaginationSchema = z.object({
  current_page: z.number().int(),
  last_page: z.number().int(),
  total: z.number().int(),
});

const NodesResponseSchema = z.object({ nodes: z.array(NodeSchema) });
const ThreadsResponseSchema = z.object({
  threads: z.array(ThreadSchema),
  // Forum pages list sticky threads separately, on page 1 only.
  sticky: z.array(ThreadSchema).optional(),
  pagination: PaginationSchema,
});
const ThreadResponseSchema = z.object({ thread: ThreadSchema });
const ThreadPostsResponseSchema = z.object({
  thread: ThreadSchema,
  posts: z.array(PostSchema),
  pagination: PaginationSchema,
});
const PostResponseSchema = z.object({ post: PostSchema });
const ThreadWriteSchema = ThreadResponseSchema.extend({
  success: z.literal(true),
});
const PostWriteSchema = PostResponseSchema.extend({
  success: z.literal(true),
});

const ErrorResponseSchema = z.object({
  errors: z.array(z.object({ code: z.string(), message: z.string() })).min(1),
});

export type XenForoNode = z.infer<typeof NodeSchema>;
export type XenForoThread = z.infer<typeof ThreadSchema>;
export type XenForoPost = z.infer<typeof PostSchema>;
export type XenForoPagination = z.infer<typeof PaginationSchema>;

/** A failure to report to the user as text, without a stack trace. */
export class StormForumError extends Error {
  override readonly name = "StormForumError";
}

export type StormForumFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

type Params = Readonly<Record<string, string>>;

const UNCERTAIN_WRITE =
  " The write may have been applied: read the forum before retrying.";

function parseJson(text: string): unknown {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  return body;
}

function describeFailure(status: number, body: unknown): string {
  const parsed = ErrorResponseSchema.safeParse(body);
  if (!parsed.success) {
    return `The forum answered HTTP ${String(status)} without a XenForo API error.`;
  }
  const details = parsed.data.errors
    .map((error) => `${error.message} (${error.code})`)
    .join("; ");
  return `XenForo HTTP ${String(status)}: ${details}`;
}

export class StormForumClient {
  private readonly apiKey: string;
  private readonly fetchFn: StormForumFetch;

  constructor(options: {
    readonly apiKey: string;
    readonly fetchFn?: StormForumFetch;
  }) {
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
  }

  async listNodes(): Promise<readonly XenForoNode[]> {
    const body = await this.get("nodes/", NodesResponseSchema);
    return body.nodes;
  }

  async listThreads(input: {
    readonly forumId?: string | undefined;
    readonly page: string;
  }): Promise<{
    readonly threads: readonly XenForoThread[];
    readonly pagination: XenForoPagination;
  }> {
    const path =
      input.forumId === undefined
        ? "threads/"
        : `forums/${input.forumId}/threads`;
    const body = await this.get(path, ThreadsResponseSchema, {
      page: input.page,
    });
    return {
      threads: [...(body.sticky ?? []), ...body.threads],
      pagination: body.pagination,
    };
  }

  readThread(
    threadId: string,
    page: string,
  ): Promise<z.infer<typeof ThreadPostsResponseSchema>> {
    return this.get(`threads/${threadId}/`, ThreadPostsResponseSchema, {
      with_posts: "1",
      page,
    });
  }

  async readPost(postId: string): Promise<{
    readonly thread: XenForoThread;
    readonly post: XenForoPost;
  }> {
    const { post } = await this.get(`posts/${postId}/`, PostResponseSchema);
    const { thread } = await this.get(
      `threads/${String(post.thread_id)}/`,
      ThreadResponseSchema,
    );
    return { thread, post };
  }

  async createThread(input: {
    readonly forumId: string;
    readonly title: string;
    readonly message: string;
  }): Promise<XenForoThread> {
    const body = await this.post("threads/", ThreadWriteSchema, {
      node_id: input.forumId,
      title: input.title,
      message: input.message,
    });
    return body.thread;
  }

  async createReply(threadId: string, message: string): Promise<XenForoPost> {
    const body = await this.post("posts/", PostWriteSchema, {
      thread_id: threadId,
      message,
    });
    return body.post;
  }

  async editPost(postId: string, message: string): Promise<XenForoPost> {
    const body = await this.post(`posts/${postId}/`, PostWriteSchema, {
      message,
    });
    return body.post;
  }

  private get<T>(
    path: string,
    schema: z.ZodType<T>,
    params?: Params,
  ): Promise<T> {
    return this.request("GET", path, schema, params);
  }

  private post<T>(
    path: string,
    schema: z.ZodType<T>,
    params: Params,
  ): Promise<T> {
    return this.request("POST", path, schema, params);
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    schema: z.ZodType<T>,
    fields: Params | undefined,
  ): Promise<T> {
    const isWrite = method === "POST";
    const uncertain = isWrite ? UNCERTAIN_WRITE : "";
    const url = new URL(`/api/${path}`, STORM_FORUM_URL);
    const params = new URLSearchParams(fields);
    if (!isWrite) url.search = params.toString();

    let status: number;
    let text: string;
    try {
      const response = await this.fetchFn(url.href, {
        method,
        headers: { "XF-Api-Key": this.apiKey, Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(isWrite ? { body: params } : {}),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new StormForumError(
        `Could not reach ${STORM_FORUM_URL}: ${reason}.${uncertain}`,
        { cause: error },
      );
    }

    const body = parseJson(text);
    if (status !== 200) {
      throw new StormForumError(
        `${describeFailure(status, body)}${status >= 500 ? uncertain : ""}`,
      );
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new StormForumError(
        `Unexpected response from ${method} /api/${path}: ${z.prettifyError(parsed.error)}${uncertain}`,
      );
    }
    return parsed.data;
  }
}
