import type {
  ActionItem,
  PermissionTask,
} from "@shepherdjerred/iris-protocol/permissions";
import type { FillTaskItem } from "#src/features/approvals/task-choice.ts";

export function makeAction(overrides: Partial<ActionItem> = {}): ActionItem {
  return {
    type: "action",
    kind: "mc_command",
    scopeKey: "mc:moderation",
    scopeLabel: "TSMC moderation",
    label: "Ban TestPlayer",
    fingerprint: "a".repeat(64),
    onceOnly: false,
    details: {},
    ...overrides,
  };
}

export function makeFill(overrides: Partial<FillTaskItem> = {}): FillTaskItem {
  return {
    type: "fill",
    kind: "login",
    site: "https://shop.example.com",
    domain: "example.com",
    includeIdentity: false,
    choices: [{ id: "login-1", title: "Example", hint: "jamie@example.com" }],
    identityChoices: [],
    ...overrides,
  };
}

export function makeTask(
  overrides: Partial<PermissionTask> = {},
): PermissionTask {
  return {
    id: "task-1",
    chatId: "home",
    title: "Ban a spammer",
    items: [makeAction()],
    durations: ["once", "chat", "all_30d", "always"],
    status: "pending",
    duration: null,
    createdAt: "2026-12-29T00:00:00.000Z",
    expiresAt: "2026-12-29T00:10:00.000Z",
    resolvedAt: null,
    ...overrides,
  };
}
