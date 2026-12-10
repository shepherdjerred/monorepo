import { PreferencesSchema, type StormPreferences } from "./preferences.ts";

type Appearance = StormPreferences["appearance"];

const toggleSelector = ".stormAppearanceToggle";
const optionSelector = "[data-storm-appearance-option]";

function panelOf(toggle: Element): HTMLElement | null {
  const id = toggle.getAttribute("aria-controls");
  return id === null
    ? null
    : toggle.ownerDocument.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
}

function setOpen(toggle: Element, open: boolean): void {
  const panel = panelOf(toggle);
  if (panel === null) throw new Error("Missing Storm appearance menu");
  panel.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
}

function openToggles(doc: Document): Element[] {
  return [...doc.querySelectorAll(`${toggleSelector}[aria-expanded="true"]`)];
}

/**
 * The footer's quick appearance menu, like the forum's style-variation
 * button: it opens System, Light, and Dark, and choosing one saves only the
 * appearance through the same preference sync as the full picker.
 */
export function startAppearanceMenus(
  doc: Document,
  choose: (appearance: Appearance) => Promise<void>,
): void {
  doc.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const option = target.closest<HTMLElement>(optionSelector);
    if (option !== null) {
      const appearance = PreferencesSchema.shape.appearance.parse(
        option.dataset["stormAppearanceOption"],
      );
      const toggle = option
        .closest(".stormAppearanceQuick")
        ?.querySelector<HTMLElement>(toggleSelector);
      if (toggle !== undefined && toggle !== null) {
        setOpen(toggle, false);
        toggle.focus();
      }
      void choose(appearance);
      return;
    }
    const toggle = target.closest(toggleSelector);
    for (const open of openToggles(doc))
      if (open !== toggle && panelOf(open)?.contains(target) !== true)
        setOpen(open, false);
    if (toggle !== null)
      setOpen(toggle, toggle.getAttribute("aria-expanded") !== "true");
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const open of openToggles(doc)) {
      setOpen(open, false);
      if (open instanceof HTMLElement) open.focus();
    }
  });
  doc.addEventListener("focusin", (event) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    for (const open of openToggles(doc))
      if (open.closest(".stormAppearanceQuick")?.contains(target) !== true)
        setOpen(open, false);
  });
}

/** Marks the saved appearance in every quick menu. */
export function syncAppearanceOptions(
  root: ParentNode,
  appearance: Appearance,
): void {
  for (const option of root.querySelectorAll<HTMLElement>(optionSelector))
    option.setAttribute(
      "aria-pressed",
      String(option.dataset["stormAppearanceOption"] === appearance),
    );
}
