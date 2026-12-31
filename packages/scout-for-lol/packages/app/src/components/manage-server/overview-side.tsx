import type { DiscordGuildId, PermissionSet } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Link } from "react-router";
import { ManageSection } from "#src/components/manage-server/manage-section.tsx";
import {
  AccessSection,
  ChangesSection,
  PlayersSection,
} from "#src/components/manage-server/server-side.tsx";

/** The narrow column: players, who can change things, and recent changes. */
export function OverviewSide(props: {
  guildId: DiscordGuildId;
  perms: PermissionSet;
  viewerId: string | undefined;
  ownerName: string | undefined;
  more: readonly { to: string; label: string }[];
}) {
  const { guildId, perms, viewerId } = props;
  return (
    <div className="grid min-w-0 gap-4">
      {perms.can("players", "read") ? (
        <PlayersSection guildId={guildId} viewerId={viewerId} />
      ) : null}
      {perms.can("roles", "read") ? (
        <AccessSection
          guildId={guildId}
          viewerId={viewerId}
          ownerName={props.ownerName}
          canGrant={perms.can("roles", "grant")}
        />
      ) : null}
      {perms.can("audit", "read") ? <ChangesSection guildId={guildId} /> : null}
      <Panel variant="open">
        <Link to="/welcome" className={chipVariants({ variant: "ghost" })}>
          Setup guide
        </Link>
      </Panel>
      {props.more.length === 0 ? null : (
        <ManageSection title="More" variant="open">
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {props.more.map((link) => (
              <li key={link.to}>
                <Link
                  to={link.to}
                  className={chipVariants({ variant: "ghost" })}
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </ManageSection>
      )}
    </div>
  );
}
