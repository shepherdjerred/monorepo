import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Link } from "react-router";
import { MissingState } from "#src/components/page-notices.tsx";
import { LiveShell } from "#src/components/live/live-shell.tsx";

/** The two players cannot be compared: say why, and the way back. */
export function CompareUnavailable(props: { title: string }) {
  return (
    <LiveShell>
      <MissingState
        title={props.title}
        actions={
          <Link to="/players" className={chipVariants({ variant: "default" })}>
            Players
          </Link>
        }
      />
    </LiveShell>
  );
}
