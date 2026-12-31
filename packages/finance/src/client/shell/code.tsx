/** Parts of the app that load the first time they are shown. */

import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";

/** A release removes the files an open tab still asks for. */
export class CodeMissingError extends Error {
  constructor(cause: unknown) {
    super(
      "Finance may have been updated since you opened it. Reload the page to get the new version.",
      { cause },
    );
    this.name = "CodeMissingError";
  }
}

export function useCode<T>(name: string, load: () => Promise<T>): Loaded<T> {
  return Loaded.fromQuery(
    useQuery({
      queryKey: ["code", name],
      queryFn: async () => {
        try {
          return await load();
        } catch (error) {
          throw new CodeMissingError(error);
        }
      },
      staleTime: Infinity,
      gcTime: Infinity,
    }),
  );
}

/** A page whose code loads when somebody first goes there. */
export function pageOf<T>(
  name: string,
  load: () => Promise<T>,
  render: (code: T) => ReactNode,
): () => ReactElement {
  return function LoadedPage() {
    const code = useCode(name, load);
    return (
      <LoadingBlock values={{ code }}>
        {(loaded) => render(loaded.code)}
      </LoadingBlock>
    );
  };
}
