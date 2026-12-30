import { createArtifacts } from "./artifacts.ts";
import { createBoards } from "./boards.ts";
import { createEvents } from "./events.ts";
import { createFeedback } from "./feedback.ts";
import { createInbox } from "./inbox.ts";
import {
  listArtifactsPage,
  listBoardsPage,
  listThreadsPage,
} from "./list-pages.ts";
import { createMaintenance } from "./maintenance.ts";
import { createBoardMentions, type BacklinkOptions } from "./mentions.ts";
import { createState } from "./state.ts";
import { createThreads } from "./threads.ts";
import type { Deps } from "./types.ts";
import { createUploads } from "./uploads.ts";
import { createWaiters } from "./waiters.ts";
import { createWaitersView } from "./waiters-view.ts";
import { createWorkbooks } from "./workbook/index.ts";

export type Services = ReturnType<typeof createServices>;

/** Every use case, built over one set of dependencies. */
export function createServices(deps: Deps, backlinks?: BacklinkOptions) {
  const waiters = createWaiters();
  const uploads = createUploads(deps);
  return {
    deps,
    boards: createBoards(deps),
    artifacts: createArtifacts(deps),
    events: createEvents(deps),
    pages: {
      boards: (input: Parameters<typeof listBoardsPage>[1]) =>
        listBoardsPage(deps, input),
      artifacts: (input: Parameters<typeof listArtifactsPage>[1]) =>
        listArtifactsPage(deps, input),
      threads: (input: Parameters<typeof listThreadsPage>[1]) =>
        listThreadsPage(deps, input),
    },
    state: createState(deps),
    threads: createThreads(deps),
    feedback: createFeedback(deps),
    uploads,
    workbooks: createWorkbooks(deps, uploads),
    inbox: createInbox(deps),
    maintenance: createMaintenance(deps),
    mentions: createBoardMentions(deps, backlinks),
    waiters,
    waitersView: createWaitersView(deps, waiters),
  };
}
