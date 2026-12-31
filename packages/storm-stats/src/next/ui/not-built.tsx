import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";

/** Stands in for part of a page until it is built. Never fill it with numbers. */
export function NotBuiltYet({ title }: { readonly title: string }): ReactNode {
  return (
    <Panel title={title} note="Not built yet">
      <p className="statsNotBuilt">
        This part of the new Stats site isn&apos;t built yet.
      </p>
    </Panel>
  );
}
