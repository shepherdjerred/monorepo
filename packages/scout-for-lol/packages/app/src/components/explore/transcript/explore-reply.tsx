import type { ReactNode } from "react";
import { CompassStar } from "@scout-for-lol/design-system/art";

/** Scout's side of a chat: its star, then whatever it has to say. */
export function ExploreReply(props: {
  readonly working?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1.875rem_minmax(0,1fr)] gap-3 sm:grid-cols-[2.5rem_minmax(0,1fr)] sm:gap-4">
      <span className="[&>svg]:h-auto [&>svg]:w-full">
        <CompassStar size="avatar" working={props.working ?? false} />
      </span>
      <div className="min-w-0 space-y-4 pt-0.5 sm:pt-1.5">{props.children}</div>
    </div>
  );
}
