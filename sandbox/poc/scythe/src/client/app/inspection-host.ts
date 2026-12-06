/** A fixed sibling of the dialog's scrolling content, inside its native top layer. */
export function inspectionHost(anchor?: Element | null): Element {
  const dialog = anchor?.closest("dialog[open]");
  return (
    dialog?.querySelector(":scope > .dialog-inspection-layer") ??
    dialog ??
    document.body
  );
}
