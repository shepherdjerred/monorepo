import { useEffect, useRef, type ReactNode } from "react";

export function Popover(props: {
  open: boolean;
  onClose: () => void;
  align?: "start" | "end";
  placement?: "bottom" | "top";
  className?: string;
  label: string;
  trigger: ReactNode;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { open, onClose } = props;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent): void {
      const target = event.target;
      if (
        rootRef.current !== null &&
        target instanceof Node &&
        !rootRef.current.contains(target)
      ) {
        onClose();
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose]);

  const align = props.align ?? "end";
  const placement = props.placement ?? "bottom";

  return (
    <div ref={rootRef} className="popover-anchor">
      {props.trigger}
      {open ? (
        <div
          className={`popover-panel popover-${align} popover-${placement}${
            props.className === undefined ? "" : ` ${props.className}`
          }`}
          role="dialog"
          aria-label={props.label}
        >
          {props.children}
        </div>
      ) : null}
    </div>
  );
}
