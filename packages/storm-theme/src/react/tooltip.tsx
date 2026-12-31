import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import {
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { TooltipPopup } from "./tooltip-popup.tsx";

export type TooltipProps = {
  readonly content: ReactNode;
  /**
   * Text, which becomes a dotted-underlined button, or one focusable element
   * (a button or link) that accepts a ref and DOM props.
   */
  readonly children: string | ReactElement;
  /** Use `label` when the content is the only name of an icon button. */
  readonly kind?: "description" | "label";
};

/**
 * Opens on hover, keyboard focus and tap; Escape or a tap elsewhere closes it.
 * A tap on a link follows the link instead. For many small marks, such as
 * chart points, use `TooltipGroup`.
 */
export function Tooltip({
  content,
  children,
  kind = "description",
}: TooltipProps): ReactNode {
  const [open, setOpen] = useState(false);
  const pointerType = useRef("");
  const textId = useId();
  const relation =
    kind === "label"
      ? { "aria-labelledby": textId }
      : { "aria-describedby": textId };
  return (
    <BaseTooltip.Root
      open={open}
      onOpenChange={(next, { reason }) => {
        // The mouse events a browser adds after a tap are not a real hover.
        if (reason === "trigger-hover" && pointerType.current === "touch")
          return;
        setOpen(next);
      }}
    >
      <BaseTooltip.Trigger
        {...relation}
        delay={120}
        closeDelay={140}
        closeOnClick={false}
        render={
          typeof children === "string" ? (
            <button type="button" className="stormTooltipText">
              {children}
            </button>
          ) : (
            children
          )
        }
        onFocus={(event) => {
          // Base UI skips the next focus after Escape closes a hovered bubble.
          if (event.currentTarget.matches(":focus-visible")) setOpen(true);
        }}
        onPointerEnter={(event) => {
          pointerType.current = event.pointerType;
        }}
        onClick={(event) => {
          if (
            pointerType.current === "touch" &&
            event.currentTarget.closest("a[href]") === null
          )
            setOpen(true);
        }}
      />
      <TooltipPopup>{content}</TooltipPopup>
      {/* Screen readers need the text before the bubble opens. */}
      {createPortal(
        <span hidden id={textId}>
          {content}
        </span>,
        document.body,
      )}
    </BaseTooltip.Root>
  );
}
