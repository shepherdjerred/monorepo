import { useMemo, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CategoryRuleDto,
  LocalFilterPref,
} from "@shepherdjerred/orange/shared/categories.ts";
import type {
  StoryItem,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { trackOrangeEvent } from "./analytics.ts";
import {
  applyLocalFilters,
  evaluateStoryFilters,
  getServerLocalFilters,
  readLocalFilters,
  subscribeLocalFilters,
  writeLocalFilters,
  type ActiveFilter,
} from "./filters.ts";
import { useTRPC } from "./trpc.ts";

export type FilterChange = Pick<LocalFilterPref, "action" | "threshold"> & {
  readonly rule: CategoryRuleDto;
};

/** The categories and folders, with this viewer's choices applied. */
export function useFilters(viewer: ViewerState | undefined) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const authenticated = viewer?.authenticated === true;
  const query = useQuery(
    trpc.categories.list.queryOptions(undefined, { staleTime: 60_000 }),
  );
  const local = useSyncExternalStore(
    subscribeLocalFilters,
    readLocalFilters,
    getServerLocalFilters,
  );
  const setPrefs = useMutation(
    trpc.categories.setPrefs.mutationOptions({
      onMutate: async ({ prefs }) => {
        const queryKey = trpc.categories.list.queryKey();
        await queryClient.cancelQueries({ queryKey });
        const changes = new Map(prefs.map((pref) => [pref.ruleId, pref]));
        queryClient.setQueryData(queryKey, (current) =>
          current === undefined
            ? current
            : {
                ...current,
                rules: current.rules.map((rule) => {
                  const change = changes.get(rule.id);
                  return change === undefined
                    ? rule
                    : {
                        ...rule,
                        action: change.action,
                        threshold: change.threshold,
                      };
                }),
              },
        );
      },
      onSettled: () =>
        queryClient.invalidateQueries({ queryKey: trpc.categories.pathKey() }),
    }),
  );

  const rules = useMemo(() => {
    const loaded = query.data?.rules ?? [];
    return authenticated ? loaded : applyLocalFilters(loaded, local);
  }, [query.data, authenticated, local]);

  const active = useMemo(
    () => rules.filter((rule) => rule.action !== "OFF"),
    [rules],
  );

  const change = ({ rule, action, threshold }: FilterChange) => {
    trackOrangeEvent("orange:filter_changed", {
      category: rule.isPreset ? rule.slug : "custom",
      action,
      threshold,
    });
    if (authenticated) {
      setPrefs.mutate({
        prefs: [
          { ruleId: rule.id, action, threshold, tagColor: rule.tagColor },
        ],
      });
      return;
    }
    writeLocalFilters({
      ...readLocalFilters(),
      [rule.id]: { action, threshold, tagColor: rule.tagColor },
    });
  };

  return {
    query,
    rules,
    active,
    folders: query.data?.folders ?? [],
    change,
    changeError: setPrefs.error,
  };
}

export type FilteredStories = ReturnType<typeof useFilteredStories>;

/** Splits a feed into what to show and what the viewer has filtered out. */
export function useFilteredStories(
  items: readonly StoryItem[],
  filters: readonly ActiveFilter[],
) {
  const [showHidden, setShowHidden] = useState(false);
  const shown = useMemo(
    () =>
      items.filter(
        (item) =>
          !item.hidden &&
          item.filteredReason === null &&
          evaluateStoryFilters(item.categoryScores, filters).hiddenBy.length ===
            0,
      ),
    [items, filters],
  );

  return {
    visible: showHidden ? items : shown,
    hiddenCount: items.length - shown.length,
    showHidden,
    toggle: () => {
      trackOrangeEvent("orange:filter_hidden_toggled", { shown: !showHidden });
      setShowHidden(!showHidden);
    },
  };
}
