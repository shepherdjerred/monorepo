import { cn } from "#src/lib/cn.ts";
import { refusalText } from "#src/lib/query/access-refusal.ts";

/** A page that went ahead without its servers says so. */
export function ServersUnavailable(props: {
  servers: "available" | "unavailable" | undefined;
  spaced?: boolean;
}) {
  return props.servers === "unavailable" ? (
    <p
      role="status"
      className={cn(
        "m-0 text-base text-scout-subtle",
        props.spaced === true && "pb-2",
      )}
    >
      {refusalText("servers_unavailable")}
    </p>
  ) : null;
}
