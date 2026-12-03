import { clsx, type ClassValue } from "clsx";

/**
 * The class list of a field control that adds the field look itself
 * (`Textarea`, `InputAddon`): `ui-field-control` and any others, each once.
 * `Field`'s control props already carry `ui-field-control`, so spreading them
 * onto such a control must not repeat it.
 */
export function fieldControlClass(...names: ClassValue[]): string {
  return [...new Set(clsx("ui-field-control", ...names).split(" "))].join(" ");
}
