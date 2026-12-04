// XenForo 2.3 leaves keyboard focus unmanaged in two native controls. Menus
// move to the end of <body>, so Escape or tabbing past the last item strands
// focus there. Off-canvas navigation neither takes nor keeps focus, ignores
// Escape and has no expanded state. These extend XenForo's own click handlers.
type XenForo = {
  Event: { extend: (name: string, extension: object) => void };
};
type MenuHandler = {
  target: HTMLElement;
  menu: HTMLElement | null;
  isOpen: () => boolean;
  close: () => void;
  stormInit: () => void;
  stormClose: () => void;
};
type OffCanvasHandler = {
  target: HTMLElement;
  menu: HTMLElement;
  stormKeys?: (event: KeyboardEvent) => void;
  isOpen: () => boolean;
  close: (instant?: boolean) => void;
  stormOpen: () => void;
  stormClose: (instant?: boolean) => void;
};

// XenForo's core script defines this global before deferred modules run.
declare const XF: XenForo | undefined;
if (typeof XF === "undefined")
  throw new Error("Storm keyboard support requires XenForo core");

const tabbableSelector =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]';

function tabbable(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(tabbableSelector)].filter(
    (element) => element.tabIndex >= 0 && element.getClientRects().length > 0,
  );
}

XF.Event.extend("menu", {
  __backup: { init: "stormInit", close: "stormClose" },
  init(this: MenuHandler) {
    this.stormInit();
    const { menu } = this;
    if (menu === null) return;
    menu.addEventListener("keydown", (event) => {
      if (event.key !== "Tab" || !this.isOpen()) return;
      const items = tabbable(menu);
      if (document.activeElement !== (event.shiftKey ? items[0] : items.at(-1)))
        return;
      // Closing returns focus to the trigger. Shift+Tab stays there; Tab's
      // native action then continues to the element after the trigger.
      this.close();
      if (event.shiftKey) event.preventDefault();
    });
  },
  close(this: MenuHandler) {
    const focused =
      this.isOpen() && this.menu?.contains(document.activeElement) === true;
    this.stormClose();
    if (focused) this.target.focus();
  },
});

XF.Event.extend("off-canvas", {
  __backup: { open: "stormOpen", close: "stormClose" },
  open(this: OffCanvasHandler) {
    if (this.isOpen()) return;
    this.stormOpen();
    const { menu } = this;
    this.target.setAttribute("aria-expanded", "true");
    this.stormKeys = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.close();
        return;
      }
      if (event.key !== "Tab") return;
      const items = tabbable(menu);
      const first = items[0];
      const last = items.at(-1);
      const active = document.activeElement;
      const outside = !menu.contains(active);
      let next: HTMLElement | undefined;
      if (event.shiftKey) {
        if (outside || active === first) next = last;
      } else if (outside || active === last) next = first;
      if (next === undefined) return;
      event.preventDefault();
      next.focus();
    };
    document.addEventListener("keydown", this.stormKeys);
    // XenForo clicks an href-less anchor on Enter keyup, so focusing the close
    // control during the opening keystroke would close the menu again.
    tabbable(menu)
      .find((element) => !element.matches("a:not([href])"))
      ?.focus();
  },
  close(this: OffCanvasHandler, instant?: boolean) {
    if (!this.isOpen()) return;
    const active = document.activeElement;
    this.stormClose(instant);
    this.target.setAttribute("aria-expanded", "false");
    if (this.stormKeys) document.removeEventListener("keydown", this.stormKeys);
    if (
      active === null ||
      active === document.body ||
      this.menu.contains(active)
    )
      this.target.focus();
  },
});

for (const trigger of document.querySelectorAll(
  '[data-xf-click~="off-canvas"]',
))
  trigger.setAttribute("aria-expanded", "false");
// The sticky navigation repeats the header logo at narrow widths; keep one tab stop.
for (const link of document.querySelectorAll<HTMLElement>(".p-nav-smallLogo a"))
  link.tabIndex = -1;

export {};
