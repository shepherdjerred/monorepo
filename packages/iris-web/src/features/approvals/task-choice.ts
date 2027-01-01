import type {
  PermissionDuration,
  PermissionTask,
  TaskChoice,
} from "@shepherdjerred/iris-protocol/permissions";

export type PermissionTaskItem = PermissionTask["items"][number];
export type FillTaskItem = Extract<PermissionTaskItem, { type: "fill" }>;
export type FillPicks = TaskChoice["fills"];

export const DURATION_LABELS: Readonly<Record<PermissionDuration, string>> = {
  once: "Once",
  chat: "This chat",
  all_30d: "All chats, 30 days",
  always: "Always",
};

/** The vault asks for a card or an address every time. */
export function isOnceOnly(item: PermissionTaskItem): boolean {
  return item.type === "action" ? item.onceOnly : item.kind !== "login";
}

/** What Iris could do again without asking, if this is approved for longer. */
export function describeLongerCover(task: PermissionTask): readonly string[] {
  const covered = task.items
    .filter((item) => !isOnceOnly(item))
    .map((item) =>
      item.type === "action" ? item.scopeLabel : `signing in to ${item.domain}`,
    );
  return [...new Set(covered)];
}

/** The first match for each fill, until the person picks another. */
function defaultPicks(task: PermissionTask): FillPicks {
  const picks: FillPicks = {};
  for (const [index, item] of task.items.entries()) {
    if (item.type === "action") continue;
    const [first] = item.choices;
    if (first === undefined) continue;
    picks[String(index)] = {
      itemId: first.id,
      identityItemId: item.includeIdentity
        ? (item.identityChoices[0]?.id ?? null)
        : null,
    };
  }
  return picks;
}

export function resolvePicks(
  task: PermissionTask,
  changed: FillPicks,
): FillPicks {
  return { ...defaultPicks(task), ...changed };
}

/** False while a site has nothing saved for it, because nothing could fill it. */
export function canFillAll(task: PermissionTask): boolean {
  return task.items.every(
    (item) => item.type === "action" || item.choices.length > 0,
  );
}
