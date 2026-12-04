import {
  Disclosure as SharedDisclosure,
  type DisclosureProps,
} from "@shepherdjerred/console-ui";

/**
 * console-ui's `Disclosure` where Delivery still draws a padded panel: `panel`
 * runs its hairline and gutter across the panel's padding, `inline` stays
 * inside what holds it.
 */
export function Disclosure({
  bleed = "panel",
  ...props
}: DisclosureProps & { bleed?: "panel" | "inline" }) {
  const disclosure = <SharedDisclosure {...props} />;
  return bleed === "inline" ? (
    disclosure
  ) : (
    <div className="bleed-panel">{disclosure}</div>
  );
}
