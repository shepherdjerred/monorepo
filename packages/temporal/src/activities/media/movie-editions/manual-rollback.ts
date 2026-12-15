import { Context } from "@temporalio/activity";
import type {
  RequestedMovieRollbackFileActivitiesV1,
  RequestedMovieRollbackNetworkActivitiesV1,
} from "@shepherdjerred/media/movie-rollback";
import type {
  createMediaFileRuntime,
  createMediaNetworkRuntime,
} from "@shepherdjerred/media/automation/network";
import { PublicationAuthorityReadBudget } from "@shepherdjerred/media/publication-authority-budget";
import { plexBindingCall } from "#activities/media/plex-binding-execution.ts";
import { invokeMovieRollbackFileActivity } from "./rollback.ts";

type FileRuntime = Pick<
  Awaited<ReturnType<typeof createMediaFileRuntime>>,
  "movie"
>;
type NetworkRuntime = Pick<
  Awaited<ReturnType<typeof createMediaNetworkRuntime>>,
  "movie"
>;
type NetworkMethod = keyof RequestedMovieRollbackNetworkActivitiesV1;

/** Each actual Activity captures one original capability before lazy loading. */
export function createRequestedMovieRollbackFileWorkerActivitiesV1(
  load: () => Promise<FileRuntime>,
): RequestedMovieRollbackFileActivitiesV1 {
  return {
    prepareRequestedMovieRollbackV1: (input) =>
      invokeMovieRollbackFileActivity({
        load,
        method: "prepareRequestedMovieRollbackV1",
        input,
        missingWorkflowMessage:
          "Requested movie rollback requires an actual Workflow Activity",
        dispatch: (movie, call) =>
          movie.prepareRequestedMovieRollbackV1(
            call.input,
            call.execution,
            call.owner,
            call.budget,
          ),
      }),
    rollbackRequestedMoviePublicationV1: (input) =>
      invokeMovieRollbackFileActivity({
        load,
        method: "rollbackRequestedMoviePublicationV1",
        input,
        missingWorkflowMessage:
          "Requested movie rollback requires an actual Workflow Activity",
        dispatch: (movie, call) =>
          movie.rollbackRequestedMoviePublicationV1(
            call.input,
            call.execution,
            call.owner,
            call.budget,
          ),
      }),
  };
}

export function createRequestedMovieRollbackNetworkWorkerActivitiesV1(
  load: () => Promise<NetworkRuntime>,
): RequestedMovieRollbackNetworkActivitiesV1 {
  function invoke<T>(
    input: Parameters<
      RequestedMovieRollbackNetworkActivitiesV1[NetworkMethod]
    >[0],
    dispatch: (
      movie: NetworkRuntime["movie"],
      ...args: Parameters<
        NetworkRuntime["movie"]["observeRequestedMovieRollbackV1"]
      >
    ) => Promise<T>,
  ) {
    const budget = new PublicationAuthorityReadBudget();
    return plexBindingCall(async (execution) => {
      const info = Context.current().info;
      const owner =
        info.workflowExecution === undefined
          ? undefined
          : {
              workflowId: info.workflowExecution.workflowId,
              runId: info.workflowExecution.runId,
              activityId: info.activityId,
            };
      const runtime = await load();
      execution.assertActive();
      return dispatch(runtime.movie, input, execution, budget, owner);
    });
  }
  return {
    observeRequestedMovieRollbackV1: (input) =>
      invoke(input, (movie, ...args) =>
        movie.observeRequestedMovieRollbackV1(...args),
      ),
    verifyRequestedMovieRollbackV1: (input) =>
      invoke(input, (movie, ...args) =>
        movie.verifyRequestedMovieRollbackV1(...args),
      ),
  };
}
