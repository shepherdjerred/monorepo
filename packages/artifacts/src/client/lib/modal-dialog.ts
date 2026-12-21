import { useEffect, useRef } from "react";

function isOutsideRect(
  rect: DOMRect,
  clientX: number,
  clientY: number,
): boolean {
  return (
    clientX < rect.left ||
    clientX > rect.right ||
    clientY < rect.top ||
    clientY > rect.bottom
  );
}

/**
 * Shared modal `<dialog>` controller using native `showModal()` +
 * `closedby="any"` with a pointer-bounds backdrop-click fallback for browsers
 * without `closedBy` support.
 */
export function useModalDialog(open: boolean) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropDownRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    dialog.setAttribute("closedby", "any");
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  function onPointerDown(event: React.PointerEvent<HTMLDialogElement>): void {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const dialog = dialogRef.current;
    if (dialog === null || event.target !== dialog) {
      backdropDownRef.current = false;
      return;
    }
    backdropDownRef.current = isOutsideRect(
      dialog.getBoundingClientRect(),
      event.clientX,
      event.clientY,
    );
  }

  function onPointerUp(event: React.PointerEvent<HTMLDialogElement>): void {
    if ("closedBy" in HTMLDialogElement.prototype || !backdropDownRef.current) {
      backdropDownRef.current = false;
      return;
    }
    backdropDownRef.current = false;
    const dialog = dialogRef.current;
    if (
      dialog !== null &&
      isOutsideRect(
        dialog.getBoundingClientRect(),
        event.clientX,
        event.clientY,
      )
    ) {
      dialog.close();
    }
  }

  return { dialogRef, onPointerDown, onPointerUp };
}
