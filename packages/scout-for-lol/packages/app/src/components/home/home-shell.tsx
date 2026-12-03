import type { ReactNode } from "react";
import { DelayedLoadingState } from "#src/components/chrome/section-skeleton.tsx";

/** The column Home sits in. */
export function HomeShell(props: { children: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[1128px] gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14">
      {props.children}
    </div>
  );
}

export function HomeLoading() {
  return (
    <HomeShell>
      {/* A heading and a status from the first frame; the spinner is delayed so
          a fast read never flashes it. */}
      <h1 className="scout-sr-only">Home</h1>
      <p role="status" className="scout-sr-only">
        Loading…
      </p>
      <DelayedLoadingState />
    </HomeShell>
  );
}
