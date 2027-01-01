import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SettingValue } from "#account/contract.ts";
import { useTRPC, type SaveResult, type Settings } from "#account/web/trpc.ts";

const CHECK_OFTEN_MS = 10_000;

/** The player's settings, read more often while Minecraft is likely to answer. */
export function usePlayerSettings(playerId: string) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const [checkOftenUntil, setCheckOftenUntil] = useState(0);
  const options = trpc.settings.queryOptions(
    { playerId },
    {
      refetchInterval: () => (Date.now() < checkOftenUntil ? 1000 : 5000),
    },
  );
  const query = useQuery(options);
  const save = useMutation(
    trpc.saveSettings.mutationOptions({
      onMutate: () => client.cancelQueries({ queryKey: options.queryKey }),
      onSuccess: (results, { changes }) => {
        setCheckOftenUntil(Date.now() + CHECK_OFTEN_MS);
        client.setQueryData(options.queryKey, (prior) =>
          prior === undefined ? prior : withSent(prior, results, changes),
        );
      },
      onSettled: () => client.invalidateQueries({ queryKey: options.queryKey }),
    }),
  );
  return { query, save };
}

/** Shows the sent changes as waiting at once, before the next read. */
function withSent(
  settings: Settings,
  results: readonly SaveResult[],
  changes: readonly { key: string; value: SettingValue }[],
): Settings {
  const sent = { ...settings.changes };
  for (const result of results) {
    const change = changes.find(({ key }) => key === result.key);
    if (change !== undefined && result.status === "sent")
      sent[result.key] = { id: result.id, value: change.value, result: null };
  }
  return { ...settings, changes: sent };
}

/** The value a control shows when nobody has touched it. */
function savedValue(settings: Settings, key: string): SettingValue | undefined {
  const change = settings.changes[key];
  if (change?.result === null) return change.value;
  const current = settings.settings[key];
  return current?.status === "available" ? current.value : undefined;
}

export type RowState =
  | { kind: "idle" | "unsaved" | "saved" }
  | { kind: "waiting"; id: string }
  | { kind: "refused"; reason: string };

/** What someone changed on this page, and what became of it. */
export function useDrafts(
  settings: Settings,
  save: ReturnType<typeof usePlayerSettings>["save"],
  playerId: string,
) {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, SettingValue>>(
    new Map(),
  );
  const [results, setResults] = useState<readonly SaveResult[]>([]);
  // Only this visit's results are news, not one from last week.
  const [old] = useState(
    () =>
      new Set(
        Object.values(settings.changes)
          .filter(({ result }) => result !== null)
          .map(({ id }) => id),
      ),
  );
  /** The change to this setting in a save that is still on its way. */
  const sending = (key: string) =>
    save.isPending
      ? save.variables.changes.find((change) => change.key === key)
      : undefined;
  const unsaved = [...drafts]
    .filter(
      ([key, value]) =>
        savedValue(settings, key) !== value ||
        // Changed back since: the save would undo that.
        (sending(key)?.value ?? value) !== value,
    )
    .map(([key, value]) => ({ key, value }));

  const stateOf = (key: string): RowState => {
    if (unsaved.some((change) => change.key === key))
      return { kind: "unsaved" };
    const refused = results.find((result) => result.key === key);
    if (refused?.status === "refused")
      return { kind: "refused", reason: refused.reason };
    const change = settings.changes[key];
    if (change === undefined || old.has(change.id)) return { kind: "idle" };
    if (change.result === null) return { kind: "waiting", id: change.id };
    if (change.result.status === "rejected")
      return { kind: "refused", reason: change.result.reason };
    // The player may have changed it again in the game since.
    return savedValue(settings, key) === change.result.value
      ? { kind: "saved" }
      : { kind: "idle" };
  };

  return {
    unsaved: unsaved.length,
    stateOf,
    /** The settings in the last save, for its summary. */
    lastSaved: results.map(({ key }) => key),
    valueOf: (key: string) => drafts.get(key) ?? savedValue(settings, key),
    change: (key: string, value: SettingValue) => {
      const next = new Map(drafts).set(key, value);
      // Changed back, so it follows the game again. While its save is on its way,
      // the saved value is about to differ, so the draft is still needed.
      if (sending(key) === undefined && value === savedValue(settings, key))
        next.delete(key);
      setDrafts(next);
      setResults(results.filter((result) => result.key !== key));
    },
    undo: () => {
      setDrafts(new Map());
    },
    save: () => {
      save.mutate(
        { playerId, changes: unsaved },
        {
          onSuccess: (saved, { changes }) => {
            setResults(saved);
            // Keep what was changed again while this was on its way, unless that
            // put back a value the server then refused to change.
            setDrafts((now) => {
              const kept = new Map(now);
              for (const { key, value } of changes) {
                const refused = saved.some(
                  (result) => result.key === key && result.status === "refused",
                );
                const draft = kept.get(key);
                if (
                  draft === value ||
                  (refused && draft === savedValue(settings, key))
                )
                  kept.delete(key);
              }
              return kept;
            });
          },
        },
      );
    },
  };
}

export type Drafts = ReturnType<typeof useDrafts>;
