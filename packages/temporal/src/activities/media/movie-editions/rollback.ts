import { Context } from "@temporalio/activity";
import type { MovieFileActivitiesV4 } from "@shepherdjerred/media/movie-lifecycle";
import type { createMediaFileRuntime } from "@shepherdjerred/media/automation/network";
import { PublicationAuthorityReadBudget } from "@shepherdjerred/media/publication-authority-budget";
import { compensationCall } from "#activities/media/compensation-execution.ts";

type Runtime = Pick<
  Awaited<ReturnType<typeof createMediaFileRuntime>>,
  "movie"
>;
type Method = "prepareMovieRollbackV4" | "rollbackMoviePublicationV4";

type MovieRollbackActivityOwner = {
  workflowId: string;
  runId: string;
  activityId: string;
};

/** Capture original SDK capability, owner, and budget before lazy loading. */
export function invokeMovieRollbackFileActivity<TInput, TResult>(options: {
  load: () => Promise<Runtime>;
  method: string;
  input: TInput;
  missingWorkflowMessage: string;
  dispatch: (
    movie: Runtime["movie"],
    invocation: {
      input: TInput;
      execution: Parameters<Runtime["movie"]["prepareMovieRollbackV4"]>[1];
      owner: MovieRollbackActivityOwner;
      budget: PublicationAuthorityReadBudget;
    },
  ) => Promise<TResult>;
}): Promise<TResult> {
  const observed = { wall: Date.now(), monotonic: performance.now() };
  const budget = new PublicationAuthorityReadBudget();
  return compensationCall(async (sdk) => {
    const info = Context.current().info;
    if (info.workflowExecution === undefined)
      throw new Error(options.missingWorkflowMessage);
    const owner: MovieRollbackActivityOwner = {
      workflowId: info.workflowExecution.workflowId,
      runId: info.workflowExecution.runId,
      activityId: info.activityId,
    };
    const runtime = await options.load();
    sdk.assertActive();
    return options.dispatch(runtime.movie, {
      input: options.input,
      execution: {
        ...sdk,
        observed,
        checkpoint: () => sdk.checkpoint(options.method),
      },
      owner,
      budget,
    });
  });
}

/** Owner and original SDK capability precede runtime/configuration loading.
 * Admission and native inverse are separate durable Activities. */
export function createMovieRollbackFileWorkerActivitiesV4(
  load: () => Promise<Runtime>,
): Pick<MovieFileActivitiesV4, Method> {
  return {
    prepareMovieRollbackV4: (input) =>
      invokeMovieRollbackFileActivity({
        load,
        method: "prepareMovieRollbackV4",
        input,
        missingWorkflowMessage:
          "Movie rollback requires an actual Workflow Activity",
        dispatch: (movie, call) =>
          movie.prepareMovieRollbackV4(
            call.input,
            call.execution,
            call.owner,
            call.budget,
          ),
      }),
    rollbackMoviePublicationV4: (input) =>
      invokeMovieRollbackFileActivity({
        load,
        method: "rollbackMoviePublicationV4",
        input,
        missingWorkflowMessage:
          "Movie rollback requires an actual Workflow Activity",
        dispatch: (movie, call) =>
          movie.rollbackMoviePublicationV4(
            call.input,
            call.execution,
            call.owner,
            call.budget,
          ),
      }),
  };
}
