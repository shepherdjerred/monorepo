import type { RenderLinkProps } from "@shepherdjerred/console-ui";
import { Link } from "react-router";

/** Draws console-ui links (back link, sidebar rows) with the router's `Link`. */
export function routerLink({
  href,
  className,
  "aria-current": ariaCurrent,
  children,
}: RenderLinkProps): React.JSX.Element {
  return (
    <Link to={href} className={className} aria-current={ariaCurrent}>
      {children}
    </Link>
  );
}
