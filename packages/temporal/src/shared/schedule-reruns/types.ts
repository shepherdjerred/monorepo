/** Why a failed run of an opted-in schedule is left for its next slot. */
export type RerunRefusal =
  /** An operator paused the schedule. */
  | "paused"
  /** The schedule is not on the server. */
  | "schedule_missing"
  /** The run was cancelled or terminated. */
  | "operator_stopped"
  /** The run's outcome cannot be read. */
  | "outcome_unknown"
  /** The code that failed marked the failure as non-retryable. */
  | "non_retryable"
  /** The recorded failure is not a known transient one. */
  | "not_transient"
  /** The failed run belongs to an earlier slot. */
  | "earlier_slot"
  /** A rerun could still be going when the next slot starts. */
  | "next_slot_too_close";

export type RerunDecision =
  /** The latest run succeeded, or a run is still going. */
  | { kind: "idle" }
  /** A rerun is due once the delay has passed. */
  | { kind: "pending"; eligibleAt: string }
  | { kind: "rerun"; failedRunId: string; rerunNumber: number }
  | { kind: "exhausted"; reruns: number }
  | { kind: "refused"; reason: RerunRefusal };

export type RerunAssessment = { scheduleId: string; decision: RerunDecision };

export type ScheduleRerunPlan = {
  enabled: boolean;
  assessments: RerunAssessment[];
};

export type TriggerRerunInput = { scheduleId: string; failedRunId: string };

/** `started` is false when a fresh read no longer calls for this rerun. */
export type TriggerRerunResult = { started: boolean };

/**
 * Declared here and not inferred from the implementation, so the Workflow does
 * not depend on the schedule catalog the Activities read.
 */
export type ScheduleRerunActivities = {
  /** Reads the opted-in schedules and publishes their state; starts nothing. */
  planScheduleReruns: () => Promise<ScheduleRerunPlan>;
  /** Never retried by the Workflow: a lost reply may still be a started run. */
  triggerScheduleRerun: (
    input: TriggerRerunInput,
  ) => Promise<TriggerRerunResult>;
};
