import { BackLink } from "@shepherdjerred/console-ui";
import { Link } from "react-router";

/**
 * console-ui's arrow back link for a `HeaderBar`'s `lead`, routed in the
 * app. `label` names the page it returns to ("Back to Reports" for a screen
 * reader).
 */
export function HubBackLink({
  to,
  label,
}: {
  readonly to: string;
  readonly label: string;
}): React.JSX.Element {
  return (
    <BackLink
      href={to}
      label={label}
      renderLink={({ href, ...props }) => <Link to={href} {...props} />}
    />
  );
}
