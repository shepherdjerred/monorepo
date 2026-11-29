import type { ComponentProps } from "react";
import type { TaskEditor } from "./task-editor.tsx";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";

export function TaskEditorLoader(props: ComponentProps<typeof TaskEditor>) {
  const query = useQuery({
    queryKey: ["tasknotes", "task-editor-module"],
    queryFn: () => import("./task-editor.tsx"),
    // The service worker can serve this chunk while the device is offline.
    networkMode: "always",
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  return (
    <LoadingBlock
      values={{ module: Loaded.fromQuery(query) }}
      delayMs={0}
      minDurationMs={0}
      fallback={
        <p role="status" className="empty">
          Opening task…
        </p>
      }
      renderError={() => (
        <div role="alert">
          Could not open the task editor.{" "}
          <button
            type="button"
            onClick={() => {
              globalThis.location.reload();
            }}
          >
            Reload page
          </button>
        </div>
      )}
    >
      {({ module }) => <module.TaskEditor {...props} />}
    </LoadingBlock>
  );
}
