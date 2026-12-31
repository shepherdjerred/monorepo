import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactNode } from "react";

/** The shared bubble. Base UI keeps it on screen and tied to its anchor. */
export function TooltipPopup({
  anchor,
  children,
}: {
  readonly anchor?: Element | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <BaseTooltip.Portal>
      <BaseTooltip.Positioner
        className="stormTooltipPositioner"
        {...(anchor === undefined ? {} : { anchor })}
        sideOffset={9}
        collisionPadding={8}
      >
        <BaseTooltip.Popup className="stormTooltip" role="tooltip">
          <BaseTooltip.Arrow className="stormTooltipArrow" />
          {children}
        </BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  );
}
