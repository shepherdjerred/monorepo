/**
 * Open a picker the way a click would: a console-ui `Select` trigger or a
 * popover button is pressed. Shortcuts (S, P, F) open the picker of the
 * focused row, the open issue or the bulk bar this way.
 */
export function openPicker(element: Element | null) {
  if (element instanceof HTMLElement) {
    element.focus();
    element.click();
    return true;
  }
  return false;
}
