import type { DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { NavLink } from "react-router";
import {
  type GuildNavigationItem,
  guildWorkspacePath,
} from "#src/lib/routes/app-navigation.ts";

/** The parts of one server's management that this person can read. */
export function GuildSectionNav(props: {
  guildId: DiscordGuildId;
  items: readonly GuildNavigationItem[];
}) {
  if (props.items.length === 0) return null;
  return (
    <nav aria-label="Server management" className="flex flex-wrap gap-2">
      {props.items.map((item) => (
        <NavLink
          key={item.to}
          to={`${guildWorkspacePath(props.guildId)}/${item.to}`}
          className={({ isActive }) =>
            chipVariants({ variant: isActive ? "go" : "ghost" })
          }
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
