/**
 * Compile-time contract type pins for `@shepherdjerred/facet-protocol`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/facet-protocol`
 * (`@typescript/native --noEmit`). Pins the generated wire-protocol types and
 * the `./recurrence` API so union widening, dropped fields, or `any` leaks fail
 * compilation.
 */

import { assertType, expectTypeOf } from "vitest";
import type {
  Priority,
  QueuedCommand,
  RecurrenceBasis,
  SyncCommand,
  SyncRequest,
  SyncResponse,
  Task,
  TaskAddArgs,
  TaskDeleteArgs,
  VoiceNoteStatus,
  WhoamiResponse,
} from "@shepherdjerred/facet-protocol";
import {
  computeNextOccurrence,
  taskCompletion,
  type NextOccurrenceInput,
  type NextOccurrenceResult,
  type TaskCompletion,
} from "@shepherdjerred/facet-protocol/recurrence";

declare function inspectUnknown(value: unknown): void;

type ExpectedSyncCommandType =
  | "TaskAdd"
  | "TaskUpdate"
  | "TaskDelete"
  | "TaskComplete"
  | "TaskUncomplete"
  | "TaskReorder"
  | "TaskReschedule"
  | "TaskMove"
  | "ProjectAdd"
  | "ProjectUpdate"
  | "ProjectDelete"
  | "SectionAdd"
  | "SectionUpdate"
  | "SectionDelete"
  | "LabelAdd"
  | "LabelUpdate"
  | "LabelDelete"
  | "FilterAdd"
  | "FilterUpdate"
  | "FilterDelete"
  | "VoiceNoteUpdate"
  | "VoiceNoteDelete";

export const SYNC_COMMAND_COVERAGE: Record<SyncCommand["type"], true> = {
  TaskAdd: true,
  TaskUpdate: true,
  TaskDelete: true,
  TaskComplete: true,
  TaskUncomplete: true,
  TaskReorder: true,
  TaskReschedule: true,
  TaskMove: true,
  ProjectAdd: true,
  ProjectUpdate: true,
  ProjectDelete: true,
  SectionAdd: true,
  SectionUpdate: true,
  SectionDelete: true,
  LabelAdd: true,
  LabelUpdate: true,
  LabelDelete: true,
  FilterAdd: true,
  FilterUpdate: true,
  FilterDelete: true,
  VoiceNoteUpdate: true,
  VoiceNoteDelete: true,
};

export function assertWireProtocolContracts(): void {
  expectTypeOf<SyncCommand["type"]>().toEqualTypeOf<ExpectedSyncCommandType>();
  expectTypeOf<SyncCommand>().not.toBeAny();

  expectTypeOf<
    Extract<SyncCommand, { type: "TaskAdd" }>["args"]
  >().toEqualTypeOf<TaskAddArgs>();
  expectTypeOf<
    Extract<SyncCommand, { type: "TaskDelete" }>["args"]
  >().toEqualTypeOf<TaskDeleteArgs>();

  expectTypeOf<`${Priority}`>().toEqualTypeOf<"P1" | "P2" | "P3" | "P4">();
  expectTypeOf<`${RecurrenceBasis}`>().toEqualTypeOf<
    "Scheduled" | "Completion"
  >();
  expectTypeOf<`${VoiceNoteStatus}`>().toEqualTypeOf<
    "Pending" | "Processing" | "Ready" | "Failed"
  >();

  expectTypeOf<SyncRequest["commands"]>().toEqualTypeOf<QueuedCommand[]>();
  expectTypeOf<SyncResponse["tasks"]>().toEqualTypeOf<Task[]>();
  expectTypeOf<SyncResponse["full_sync"]>().toEqualTypeOf<boolean>();
  expectTypeOf<WhoamiResponse["authenticated"]>().toEqualTypeOf<boolean>();
}

export function assertRecurrenceContracts(): void {
  expectTypeOf(computeNextOccurrence).toBeFunction();
  expectTypeOf(computeNextOccurrence).parameters.toEqualTypeOf<
    [input: NextOccurrenceInput]
  >();
  expectTypeOf(
    computeNextOccurrence,
  ).returns.toEqualTypeOf<NextOccurrenceResult>();

  expectTypeOf(taskCompletion).toBeFunction();
  expectTypeOf(taskCompletion).returns.toEqualTypeOf<TaskCompletion>();

  expectTypeOf<NextOccurrenceResult["ended"]>().toEqualTypeOf<boolean>();
  expectTypeOf<TaskCompletion["kind"]>().toEqualTypeOf<
    "completed" | "advanced"
  >();
}

export function assertInvalidProtocolInputsRejected(
  endedResult: Extract<NextOccurrenceResult, { ended: true }>,
): void {
  // @ts-expect-error — unknown SyncCommand discriminator must be rejected
  assertType<SyncCommand>({ type: "TaskArchive", args: { id: "1" } });

  // @ts-expect-error — TaskAdd requires title and project_id, not TaskDeleteArgs
  assertType<SyncCommand>({ type: "TaskAdd", args: { id: "1" } });

  // @ts-expect-error — Priority enum rejects arbitrary strings
  assertType<`${Priority}`>("P5");

  // @ts-expect-error — NextOccurrenceInput requires rule
  computeNextOccurrence({ dueDate: "2026-01-01" });

  // @ts-expect-error — NextOccurrenceInput basis must be "Scheduled" | "Completion"
  computeNextOccurrence({ rule: "FREQ=DAILY", basis: "Manual" });

  // @ts-expect-error — nextDate does not exist on ended: true branch
  inspectUnknown(endedResult.nextDate);
}
