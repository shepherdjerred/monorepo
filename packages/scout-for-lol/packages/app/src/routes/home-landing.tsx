import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { HomeLoading } from "#src/components/home/home-shell.tsx";
import { retryRead } from "#src/lib/query/retry-read.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { ConsumerHome } from "#src/routes/consumer/consumer-home.tsx";
import { GuildPicker } from "#src/routes/guild/guild-picker.tsx";

/**
 * The page at `/`: Home for someone with consumer access, and the server
 * picker for everyone else. If access cannot be checked the picker answers,
 * as it reports that and offers the retry itself.
 */
export function HomeLanding() {
  const trpc = useTRPC();
  const statusQuery = useQuery(
    trpc.consumerPlayer.status.queryOptions(undefined, { retry: retryRead(2) }),
  );
  const status = Loaded.strict(
    Loaded.fromQuery(statusQuery, ["consumerPlayer.status"]),
  );
  if (status.status === "loading") return <HomeLoading />;
  return status.status === "done" && status.data.state === "available" ? (
    <ConsumerHome />
  ) : (
    <GuildPicker />
  );
}
