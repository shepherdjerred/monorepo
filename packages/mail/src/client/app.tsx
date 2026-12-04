import { BackLink, HeaderBar, State } from "@shepherdjerred/console-ui";

import { routerLink } from "./router-link.tsx";

/** An unknown path, inside the shell. */
export function NotFoundPage(): React.JSX.Element {
  return (
    <main id="main">
      <title>Not Found | Mail</title>
      <HeaderBar
        lead={<BackLink href="/" label="Outbox" renderLink={routerLink} />}
        title="Page not found"
        titleId="main-heading"
      />
      <State kind="empty">
        The requested Mail console route does not exist.
      </State>
    </main>
  );
}
