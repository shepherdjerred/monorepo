import {
  CATEGORY_ACTIONS,
  CATEGORY_TAG_COLORS,
  CATEGORY_THRESHOLDS,
  pickChoice,
} from "@shepherdjerred/orange/shared/choices.ts";
import type {
  CategoryRuleDto,
  CategoryTagColor,
  LocalFilterPref,
  LocalFilterStore,
  StoryCategoryScoreDto,
} from "@shepherdjerred/orange/shared/categories.ts";
import { matchesCategoryThreshold } from "@shepherdjerred/orange/shared/preset-categories.ts";

const STORAGE_KEY = "orange-local-filters";

export type ActiveFilter = Pick<
  CategoryRuleDto,
  "id" | "shortLabel" | "action" | "threshold" | "tagColor"
>;

export type StoryTag = {
  readonly ruleId: string;
  readonly label: string;
  readonly color: CategoryTagColor;
};

export type StoryFilterResult = {
  readonly hiddenBy: readonly string[];
  readonly dimmed: boolean;
  readonly tags: readonly StoryTag[];
};

export function evaluateStoryFilters(
  scores: readonly StoryCategoryScoreDto[] | undefined,
  filters: readonly ActiveFilter[],
): StoryFilterResult {
  const hiddenBy: string[] = [];
  const tags: StoryTag[] = [];
  let dimmed = false;
  for (const filter of filters) {
    const score = scores?.find((entry) => entry.ruleId === filter.id);
    if (
      score === undefined ||
      !matchesCategoryThreshold(score.probability, filter.threshold)
    ) {
      continue;
    }
    if (filter.action === "HIDE") hiddenBy.push(filter.shortLabel);
    if (filter.action === "DIM") dimmed = true;
    if (filter.action === "TAG") {
      tags.push({
        ruleId: filter.id,
        label: filter.shortLabel,
        color: filter.tagColor,
      });
    }
  }
  return { hiddenBy, dimmed, tags };
}

export function applyLocalFilters(
  rules: readonly CategoryRuleDto[],
  local: LocalFilterStore,
): CategoryRuleDto[] {
  return rules.map((rule) => {
    const pref = local[rule.id];
    return pref === undefined
      ? rule
      : {
          ...rule,
          action: pref.action,
          threshold: pref.threshold,
          tagColor: pref.tagColor ?? rule.tagColor,
        };
  });
}

let cachedRaw: string | null = null;
let cachedStore: LocalFilterStore = {};
const listeners = new Set<() => void>();

function parsePref(value: unknown): LocalFilterPref | null {
  if (typeof value !== "object" || value === null) return null;
  const action = pickChoice(CATEGORY_ACTIONS, Reflect.get(value, "action"));
  const threshold = pickChoice(
    CATEGORY_THRESHOLDS,
    Reflect.get(value, "threshold"),
  );
  if (action === undefined || threshold === undefined) return null;
  const tagColor = pickChoice(
    CATEGORY_TAG_COLORS,
    Reflect.get(value, "tagColor"),
  );
  return { action, threshold, ...(tagColor === undefined ? {} : { tagColor }) };
}

function parseStore(raw: string | null): LocalFilterStore {
  if (raw === null) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return {};
    return Object.fromEntries(
      Object.keys(value).flatMap((ruleId) => {
        const pref = parsePref(Reflect.get(value, ruleId));
        return pref === null ? [] : [[ruleId, pref]];
      }),
    );
  } catch {
    // Browser storage is user-editable, so treat bad JSON as no filters.
    return {};
  }
}

function readRaw(): string | null {
  try {
    return globalThis.localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage is blocked; filters then last until the page closes.
    return cachedRaw;
  }
}

const EMPTY_LOCAL_FILTERS: LocalFilterStore = {};

export function getServerLocalFilters(): LocalFilterStore {
  return EMPTY_LOCAL_FILTERS;
}

/** Returns the same object until the stored text changes. */
export function readLocalFilters(): LocalFilterStore {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedStore = parseStore(raw);
  }
  return cachedStore;
}

export function writeLocalFilters(next: LocalFilterStore): void {
  const raw = Object.keys(next).length === 0 ? null : JSON.stringify(next);
  cachedRaw = raw;
  cachedStore = next;
  try {
    if (raw === null) globalThis.localStorage.removeItem(STORAGE_KEY);
    else globalThis.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Storage is blocked; the in-memory copy above still applies.
  }
  for (const listener of listeners) listener();
}

export function subscribeLocalFilters(listener: () => void): () => void {
  listeners.add(listener);
  globalThis.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener("storage", listener);
  };
}
