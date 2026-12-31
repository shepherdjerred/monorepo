import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { createPermissionSet } from "@scout-for-lol/data";
import { useTRPC } from "#src/lib/query/trpc.ts";

/**
 * What this reader may have Explore make for them. Each is the same permission
 * the server checks when they confirm, so nothing offered ends in a refusal.
 */
export function useExploreAbilities(enabled: boolean): {
  competitions: boolean;
  reportGuildIds: ReadonlySet<string>;
  dares: boolean;
} {
  const trpc = useTRPC();
  const { data: guilds } = useQuery({
    ...trpc.guild.listManageable.queryOptions(),
    enabled,
  });
  const { data: dares } = useQuery({
    ...trpc.dares.status.queryOptions(),
    enabled,
  });
  return useMemo(() => {
    const allowedIn = (resource: "competitions" | "reports"): string[] =>
      (guilds ?? [])
        .filter((guild) =>
          createPermissionSet(guild.permissions).can(resource, "create"),
        )
        .map((guild) => guild.id);
    return {
      competitions: allowedIn("competitions").length > 0,
      reportGuildIds: new Set(allowedIn("reports")),
      dares:
        dares?.state === "available" &&
        dares.guilds.some((guild) => guild.daresAvailable),
    };
  }, [dares, guilds]);
}
