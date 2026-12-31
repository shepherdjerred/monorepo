import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { ServerLink } from "#src/lib/server/my-servers.ts";

/**
 * One row of ways on: what the page itself starts, then managing the server and
 * the features switched on for it.
 */
export function ServerLinks(props: {
  links: readonly ServerLink[];
  /** Join the row the links are placed in, instead of starting their own. */
  inline?: boolean;
  children?: ReactNode;
}) {
  if (props.links.length === 0 && (props.children ?? null) === null)
    return null;
  return (
    <div
      className={
        props.inline === true ? "contents" : "mt-5 flex flex-wrap gap-2"
      }
    >
      {props.children}
      {props.links.map((link) => (
        <Link
          key={link.to}
          to={link.to}
          className={chipVariants({ variant: "default" })}
        >
          {link.label}
        </Link>
      ))}
    </div>
  );
}
