import type { ReactNode } from "react";
import { State, type Figure } from "@shepherdjerred/console-ui";

/** The part of a TanStack query that decides what a panel can show. */
export type QueryState<Data = unknown> = {
  readonly data: Data | undefined;
  readonly isError: boolean;
  readonly error: { readonly message: string } | null;
};

/**
 * Figures computed from a query's data. Without data they would read as zero,
 * so each shows a dash and the reason instead. After a failed refresh they keep
 * the last loaded values and say so.
 */
export function figuresFor(
  query: QueryState,
  figures: readonly Figure[],
  loading = "Loading…",
): readonly Figure[] {
  if (query.data === undefined) {
    return figures.map((figure) => ({
      ...figure,
      value: "—",
      hint: query.isError ? "Failed to load" : loading,
      severity: "unknown",
    }));
  }
  if (!query.isError) return figures;
  return figures.map((figure) => ({
    ...figure,
    hint:
      figure.hint === undefined ? (
        "Refresh failed"
      ) : (
        <>{figure.hint} · Refresh failed</>
      ),
  }));
}

/** A count for a heading, left out until there is something to count. */
export function countFor(query: QueryState, count: number): number | undefined {
  return query.data === undefined ? undefined : count;
}

/** Says that a request failed, and whether older results are still shown. */
export function QueryError({
  query,
  noun,
}: {
  readonly query: QueryState;
  readonly noun: string;
}): React.JSX.Element | null {
  if (query.error === null) return null;
  return (
    <State kind="error">
      Failed to load {noun}: {query.error.message}
      {query.data === undefined ? "" : ". Showing the last loaded results."}
    </State>
  );
}

/** A panel's loading and failed states around content that needs its data. */
export function QueryPanel<Data>({
  query,
  noun,
  loading = `Loading ${noun}…`,
  children,
}: {
  readonly query: QueryState<Data>;
  readonly noun: string;
  readonly loading?: string;
  readonly children: (data: Data) => ReactNode;
}): React.JSX.Element {
  return (
    <>
      <QueryError query={query} noun={noun} />
      {query.data === undefined
        ? !query.isError && <State kind="loading">{loading}</State>
        : children(query.data)}
    </>
  );
}
