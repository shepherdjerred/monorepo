import type { IrisMessage } from "#src/messages.ts";

export type ActiveBranchEntry = {
  readonly message: IrisMessage;
  readonly siblingIndex: number;
  readonly siblingCount: number;
  readonly siblingIds: readonly string[];
};

/**
 * Walks the message parent tree to resolve the visible branch plus `< 1 / N >`
 * sibling metadata for non-destructive edits and regenerations.
 */
export function resolveActiveBranch(
  messages: readonly IrisMessage[],
  selectedByParent: Readonly<Record<string, string>> = {},
): readonly ActiveBranchEntry[] {
  const childrenByParent = new Map<string, IrisMessage[]>();
  for (const msg of messages) {
    const key = msg.parentMessageId ?? "__root__";
    const list = childrenByParent.get(key) ?? [];
    list.push(msg);
    childrenByParent.set(key, list);
  }

  const result: ActiveBranchEntry[] = [];
  let cursor = "__root__";
  const visited = new Set<string>();

  for (let depth = 0; depth <= messages.length; depth += 1) {
    const siblings = childrenByParent.get(cursor);
    if (siblings === undefined || siblings.length === 0) break;

    const chosenId = selectedByParent[cursor];
    const foundIdx =
      chosenId === undefined
        ? siblings.length - 1
        : siblings.findIndex((item) => item.id === chosenId);
    const siblingIndex = foundIdx === -1 ? siblings.length - 1 : foundIdx;
    const chosen = siblings[siblingIndex];
    if (chosen === undefined || visited.has(chosen.id)) break;

    visited.add(chosen.id);
    result.push({
      message: chosen,
      siblingIndex,
      siblingCount: siblings.length,
      siblingIds: siblings.map((item) => item.id),
    });
    cursor = chosen.id;
  }

  return result;
}

/**
 * Walks the `parentMessageId` chain backwards from `targetMessageId` to the
 * root, returning messages in chronological order. Set `includeTarget: false`
 * to build model prompt context strictly preceding an in-flight assistant turn
 * on any selected sibling branch.
 */
export function resolveMessageAncestry(
  messages: readonly IrisMessage[],
  targetMessageId: string,
  options: { readonly includeTarget?: boolean } = {},
): readonly IrisMessage[] {
  const byId = new Map<string, IrisMessage>();
  for (const msg of messages) {
    byId.set(msg.id, msg);
  }
  const target = byId.get(targetMessageId);
  if (target === undefined) return [];

  const chain: IrisMessage[] = [];
  const visited = new Set<string>();
  let cursor: IrisMessage | undefined =
    options.includeTarget === false
      ? target.parentMessageId === null
        ? undefined
        : byId.get(target.parentMessageId)
      : target;

  while (cursor !== undefined && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    chain.push(cursor);
    cursor =
      cursor.parentMessageId === null
        ? undefined
        : byId.get(cursor.parentMessageId);
  }

  chain.reverse();
  return chain;
}
