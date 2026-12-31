import type { StormForumInvocation } from "./args.ts";
import type { StormForumClient, XenForoPost, XenForoThread } from "./client.ts";

export type StormForumOutput = {
  readonly json: unknown;
  readonly text: string;
};

function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function threadView(thread: XenForoThread) {
  return {
    id: thread.thread_id,
    forumId: thread.node_id,
    title: thread.title,
    author: thread.username,
    replies: thread.reply_count,
    postedAt: iso(thread.post_date),
    lastPostAt: iso(thread.last_post_date),
    firstPostId: thread.first_post_id,
    sticky: thread.sticky,
    open: thread.discussion_open,
    url: thread.view_url,
  };
}

function postView(post: XenForoPost) {
  const editedAt = post.last_edit_date ?? 0;
  return {
    id: post.post_id,
    author: post.username,
    postedAt: iso(post.post_date),
    editedAt: editedAt === 0 ? null : iso(editedAt),
    message: post.message,
    url: post.view_url,
  };
}

function readOutput(
  thread: XenForoThread,
  posts: readonly XenForoPost[],
  pages: { readonly page: number; readonly lastPage: number } | null,
): StormForumOutput {
  const header = `${thread.title}  [thread ${String(thread.thread_id)}]\n${thread.view_url}`;
  const footer =
    pages === null
      ? []
      : [`Page ${String(pages.page)} of ${String(pages.lastPage)}`];
  return {
    json: {
      thread: threadView(thread),
      posts: posts.map((post) => postView(post)),
      ...pages,
    },
    text: [
      header,
      ...posts.map(
        (post) =>
          `--- post ${String(post.post_id)} by ${post.username}, ${iso(post.post_date)}\n${post.message}`,
      ),
      ...footer,
    ].join("\n\n"),
  };
}

async function listNodes(client: StormForumClient): Promise<StormForumOutput> {
  const visible = await client.listNodes();
  const nodes = visible.map((node) => ({
    id: node.node_id,
    name: node.node_name ?? null,
    title: node.title,
    description: node.description ?? "",
    type: node.node_type_id,
    parentId: node.parent_node_id,
  }));
  return {
    json: { nodes },
    text: nodes
      .map(
        (node) => `${String(node.id).padStart(5)}  ${node.type}  ${node.title}`,
      )
      .join("\n"),
  };
}

async function listThreads(
  client: StormForumClient,
  input: { readonly forum?: string | undefined; readonly page: string },
): Promise<StormForumOutput> {
  const { threads, pagination } = await client.listThreads({
    forumId: input.forum,
    page: input.page,
  });
  const views = threads.map((thread) => threadView(thread));
  return {
    json: {
      threads: views,
      page: pagination.current_page,
      lastPage: pagination.last_page,
      total: pagination.total,
    },
    text: [
      ...views.map(
        (thread) =>
          `${String(thread.id).padStart(6)}  ${thread.lastPostAt.slice(0, 10)}  ${thread.title}  (${thread.author}, ${String(thread.replies)} replies)${thread.sticky ? "  [sticky]" : ""}`,
      ),
      `Page ${String(pagination.current_page)} of ${String(pagination.last_page)}`,
    ].join("\n"),
  };
}

function writtenPost(verb: string, post: XenForoPost): StormForumOutput {
  return {
    json: {
      postId: post.post_id,
      threadId: post.thread_id,
      url: post.view_url,
    },
    text: `${verb} post ${String(post.post_id)}: ${post.view_url}`,
  };
}

export async function runStormForumCommand(
  client: StormForumClient,
  invocation: StormForumInvocation,
): Promise<StormForumOutput> {
  switch (invocation.command) {
    case "nodes":
      return listNodes(client);
    case "threads":
      return listThreads(client, invocation);
    case "read": {
      if (invocation.post !== undefined) {
        const { thread, post } = await client.readPost(invocation.post);
        return readOutput(thread, [post], null);
      }
      const { thread, posts, pagination } = await client.readThread(
        invocation.positionals[0] ?? "",
        invocation.page,
      );
      return readOutput(thread, posts, {
        page: pagination.current_page,
        lastPage: pagination.last_page,
      });
    }
    case "post": {
      const thread = await client.createThread({
        forumId: invocation.forum,
        title: invocation.title,
        message: invocation.message,
      });
      return {
        json: {
          threadId: thread.thread_id,
          postId: thread.first_post_id,
          url: thread.view_url,
        },
        text: `Created thread ${String(thread.thread_id)}: ${thread.view_url}`,
      };
    }
    case "reply":
      return writtenPost(
        "Created",
        await client.createReply(invocation.positionals[0], invocation.message),
      );
    case "edit":
      return writtenPost(
        "Edited",
        await client.editPost(invocation.positionals[0], invocation.message),
      );
  }
}
