import { useMemo } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, queryClient, trpc, useTRPC } from "#client/data/api.ts";
import { currentActor } from "#client/data/identity.ts";
import { notify, notifyError } from "#client/ui/toast.ts";
import {
  isActiveAssignmentStatus,
  type AgentAssignment,
  type DispatchProviderChoice,
} from "@shepherdjerred/agent-identity/dispatch-contract";

const ACTIVE_POLL_INTERVAL_MS = 10_000;
const MAX_ISSUES_BATCH = 500;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

export function invalidateIssueDispatch(identifier: string): void {
  void queryClient.invalidateQueries({
    queryKey: trpc.dispatch.forIssue.queryKey({ identifier }),
  });
  void queryClient.invalidateQueries({
    queryKey: trpc.dispatch.forIssues.pathKey(),
  });
  void queryClient.invalidateQueries({
    queryKey: trpc.dispatch.status.queryKey(),
  });
}

export function useDispatchStatus() {
  const client = useTRPC();
  return useQuery(
    client.dispatch.status.queryOptions(undefined, {
      staleTime: 15_000,
      retry: false,
    }),
  );
}

export function useIssueDispatch(identifier: string) {
  const client = useTRPC();
  return useQuery(
    client.dispatch.forIssue.queryOptions(
      { identifier },
      {
        staleTime: 5000,
        retry: false,
        refetchInterval: (query) => {
          const assignment = query.state.data?.assignment;
          if (assignment === null || assignment === undefined) return false;
          return isActiveAssignmentStatus(assignment.status)
            ? ACTIVE_POLL_INTERVAL_MS
            : false;
        },
      },
    ),
  );
}

export function useIssuesDispatch(
  identifiers: readonly string[],
): Readonly<Record<string, AgentAssignment>> {
  const client = useTRPC();
  const unique = useMemo(
    () => [...new Set(identifiers)].sort().slice(0, MAX_ISSUES_BATCH),
    [identifiers],
  );
  const query = useQuery(
    client.dispatch.forIssues.queryOptions(
      { identifiers: unique },
      {
        enabled: unique.length > 0,
        staleTime: 10_000,
        retry: false,
        refetchInterval: ({ state }) =>
          Object.values(state.data?.byIssue ?? {}).some((assignment) =>
            isActiveAssignmentStatus(assignment.status),
          )
            ? ACTIVE_POLL_INTERVAL_MS
            : false,
      },
    ),
  );
  return query.data?.byIssue ?? {};
}

export async function enqueueIssueDispatch(input: {
  identifier: string;
  provider?: DispatchProviderChoice;
  worker?: string | null;
  note?: string;
  restartPrReady?: boolean;
}) {
  const result = await api.dispatch.enqueue.mutate({
    actor: currentActor(),
    identifier: input.identifier,
    provider: input.provider ?? "auto",
    worker: input.worker ?? null,
    ...(input.note === undefined ? {} : { note: input.note }),
    ...(input.restartPrReady === undefined
      ? {}
      : { restartPrReady: input.restartPrReady }),
  });
  invalidateIssueDispatch(input.identifier);
  return result;
}

export async function cancelIssueDispatch(input: {
  identifier: string;
  assignmentId?: string;
  reason?: string;
}) {
  const result = await api.dispatch.cancel.mutate({
    actor: currentActor(),
    identifier: input.identifier,
    ...(input.assignmentId === undefined
      ? {}
      : { assignmentId: input.assignmentId }),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  });
  invalidateIssueDispatch(input.identifier);
  return result;
}

export async function takeOverIssueDispatch(input: {
  identifier: string;
  assignmentId?: string;
}) {
  const result = await api.dispatch.takeOver.mutate({
    actor: currentActor(),
    identifier: input.identifier,
    ...(input.assignmentId === undefined
      ? {}
      : { assignmentId: input.assignmentId }),
  });
  invalidateIssueDispatch(input.identifier);
  return result;
}

export async function sendIssuesToAgent(
  identifiers: readonly string[],
): Promise<void> {
  const results = await Promise.allSettled(
    identifiers.map((identifier) =>
      enqueueIssueDispatch({ identifier, provider: "auto" }),
    ),
  );
  const succeeded = results.filter((r) => r.status === "fulfilled").length;
  const failed = results.find((r) => r.status === "rejected");
  if (failed === undefined && succeeded > 0) {
    notify(
      succeeded === 1
        ? `Sent ${identifiers[0] ?? "issue"} to agent`
        : `Sent ${String(succeeded)} issues to agent`,
    );
    return;
  }
  notifyError(`Could not send to agent: ${errorMessage(failed?.reason)}`);
}

export function useEnqueueIssueDispatch() {
  return useMutation({
    mutationFn: enqueueIssueDispatch,
    onSuccess: (result, input) => {
      notify(
        result.created
          ? `Sent ${input.identifier} to agent`
          : `${input.identifier} is already assigned to an agent`,
      );
    },
    onError: (error) => {
      notifyError(`Could not send to agent: ${errorMessage(error)}`);
    },
  });
}

export function useCancelIssueDispatch() {
  return useMutation({
    mutationFn: cancelIssueDispatch,
    onSuccess: (_result, input) => {
      notify(`Cancelled agent run for ${input.identifier}`);
    },
    onError: (error) => {
      notifyError(`Could not cancel agent run: ${errorMessage(error)}`);
    },
  });
}

export function useTakeOverIssueDispatch() {
  return useMutation({
    mutationFn: takeOverIssueDispatch,
    onSuccess: (result, input) => {
      if (result.ok) {
        notify(`Promoted ${input.identifier} session to Herdr`);
      } else {
        notifyError(result.error ?? "Could not take over session in Herdr");
      }
    },
    onError: (error) => {
      notifyError(`Could not take over in Herdr: ${errorMessage(error)}`);
    },
  });
}
