import { Navigate } from "@tanstack/react-router";

type Search = Readonly<Record<string, unknown>>;

/** A retired URL, sent on with its search and fragment. */
export function Moved({
  to,
  adds,
}: {
  readonly to: string;
  /** Search parameters that the new page needs to show the old content. */
  readonly adds?: Search | undefined;
}): React.JSX.Element {
  return (
    <Navigate
      to={to}
      search={(search: Search) => ({ ...search, ...adds })}
      hash
      replace
    />
  );
}

export function movedTo(to: string, adds?: Search): () => React.JSX.Element {
  return function MovedRoute() {
    return <Moved to={to} adds={adds} />;
  };
}
