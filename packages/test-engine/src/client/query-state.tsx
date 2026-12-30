import type { Figure } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";

/**
 * Figures computed from a loaded value. Without data they would read as zero,
 * so each shows a dash and the reason instead. After a failed refresh they keep
 * the last loaded values and say so.
 */
export function figuresFor(
  value: Loaded<unknown>,
  figures: readonly Figure[],
  loading = "Loading…",
): readonly Figure[] {
  return Loaded.match(value, {
    loading: () =>
      figures.map((figure) => ({
        ...figure,
        value: "—",
        hint: loading,
        severity: "unknown",
      })),
    error: () =>
      figures.map((figure) => ({
        ...figure,
        value: "—",
        hint: "Failed to load",
        severity: "unknown",
      })),
    available: (_data, meta) =>
      meta.errors[0] === undefined
        ? figures
        : figures.map((figure) => ({
            ...figure,
            hint:
              figure.hint === undefined ? (
                "Refresh failed"
              ) : (
                <>{figure.hint} · Refresh failed</>
              ),
          })),
  });
}

/** A count for a heading, left out until there is something to count. */
export function countFor(
  value: Loaded<unknown>,
  count: number,
): number | undefined {
  return value.status === "loading" || value.status === "error"
    ? undefined
    : count;
}
