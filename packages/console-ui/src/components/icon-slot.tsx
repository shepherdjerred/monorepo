import type { LucideIcon } from "lucide-react";
import { isValidElement, type ReactElement } from "react";

/**
 * A row's icon: a lucide icon, or an element an app draws itself (an
 * avatar, a colour swatch, a workflow-state glyph).
 */
export type IconSlot = LucideIcon | ReactElement;

/** Draws an `IconSlot` in the given class, hidden from assistive technology. */
export function SlotIcon({
  icon,
  className,
}: {
  readonly icon: IconSlot;
  readonly className: string;
}): React.JSX.Element {
  if (isValidElement(icon)) {
    return (
      <span className={className} data-slot="" aria-hidden="true">
        {icon}
      </span>
    );
  }
  const Icon = icon;
  return <Icon className={className} aria-hidden="true" />;
}
