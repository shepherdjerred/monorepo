import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { EmptyState } from "@scout-for-lol/design-system/layout";
import { Link } from "react-router";
import { LiveShell } from "#src/components/live/live-shell.tsx";

/** The two players cannot be compared: say why, and the way back. */
export function CompareUnavailable(props: { title: string }) {
  return (
    <LiveShell>
      <EmptyState>
        <h1 className="m-0 font-display text-2xl font-bold">{props.title}</h1>
        <Link to="/players" className={chipVariants({ variant: "default" })}>
          Players
        </Link>
      </EmptyState>
    </LiveShell>
  );
}
