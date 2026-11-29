import { useQuery } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { Loaded } from "./index.ts";
import { LoadingBlock } from "./react.tsx";

/** Load a named browser chunk with the same boundary as other async data. */
export function queryComponent<Props extends object>(
  id: string,
  load: () => Promise<{ default: ComponentType<Props> }>,
  fallback?: (props: Props) => ReactNode,
): ComponentType<Props> {
  function Chunk(props: Props): ReactNode {
    const query = useQuery({
      queryKey: ["web-component-chunk", id],
      queryFn: load,
      staleTime: Infinity,
      retry: false,
      // Service workers can serve chunks while the browser is offline.
      networkMode: "always",
    });
    return (
      <LoadingBlock
        values={{ chunk: Loaded.fromQuery(query) }}
        fallback={fallback?.(props)}
        {...(fallback === undefined ? {} : { delayMs: 0, minDurationMs: 0 })}
      >
        {({ chunk }) => {
          const Component = chunk.default;
          return <Component {...props} />;
        }}
      </LoadingBlock>
    );
  }
  return Chunk;
}
