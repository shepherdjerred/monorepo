type SiteHeaderOptions = {
  /** Page sidebar moved into the compact drawer while it is open. */
  sidebar: HTMLElement | null;
  /** Receives the navigation height below the masthead whenever the header resizes. */
  onResize?: (navigationHeight: number) => void;
};

/** The forum swaps its tab row for the menu button at this width. */
const compactQuery = "(max-width: 650px)";
/** Without a masthead the logo and search are in the row too, so sooner. */
const compactQueryWithoutMasthead = "(max-width: 960px)";

/**
 * Wires a standalone surface's `.stormSiteHeader`: the sticky navigation
 * offset and its stuck shadow, the `--storm-nav-height` scroll padding, the
 * split tab menus (toggle, Escape, outside clicks, and focus leaving them),
 * account menus, and the compact drawer.
 */
export function startSiteHeader(
  header: HTMLElement,
  options: SiteHeaderOptions,
): void {
  const html = document.documentElement;
  const masthead = header.querySelector<HTMLElement>(".stormSiteTop");
  if (!masthead && header.dataset["stormMasthead"] !== "none")
    throw new Error("Missing Storm masthead");
  new ResizeObserver(() => {
    // The header's 3px top border scrolls away with the masthead.
    const mastheadHeight = (masthead?.getBoundingClientRect().height ?? 0) + 3;
    const navigationHeight =
      header.getBoundingClientRect().height - mastheadHeight;
    html.style.setProperty(
      "--storm-masthead-height",
      `${String(mastheadHeight)}px`,
    );
    html.style.setProperty(
      "--storm-nav-height",
      `${String(navigationHeight)}px`,
    );
    options.onResize?.(navigationHeight);
  }).observe(header);
  // Only the navigation row sticks; it casts the forum's shadow once the
  // masthead has scrolled away above it. A stuck masthead ends exactly at the
  // viewport edge, which still counts as intersecting without the 1px inset.
  if (masthead)
    new IntersectionObserver(
      ([entry]) => {
        if (entry === undefined) return;
        header.toggleAttribute(
          "data-storm-stuck",
          !entry.isIntersecting && entry.boundingClientRect.top < 0,
        );
      },
      { rootMargin: "-1px 0px 0px 0px" },
    ).observe(masthead);
  startMenus(header);
  startDrawer(header, options.sidebar);
}

function controlled(toggle: HTMLButtonElement): HTMLElement {
  const id = toggle.getAttribute("aria-controls");
  const target =
    id === null
      ? null
      : document.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (!target) throw new Error("Missing Storm menu panel");
  return target;
}

function setExpanded(toggle: HTMLButtonElement, open: boolean): void {
  controlled(toggle).hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.parentElement?.toggleAttribute("data-storm-open", open);
}

function startMenus(header: HTMLElement): void {
  const menuToggles = [
    ...header.querySelectorAll<HTMLButtonElement>(
      ".stormSiteNav .stormSiteNavToggle",
    ),
  ];
  const openToggles = () =>
    menuToggles.filter(
      (toggle) => toggle.getAttribute("aria-expanded") === "true",
    );
  // Header account menus, not the drawer's or footer's disclosures.
  const openDetails = () =>
    [...header.querySelectorAll<HTMLDetailsElement>("details[open]")].filter(
      (menu) => !menu.closest(".stormSiteDrawer"),
    );
  for (const toggle of menuToggles) {
    // Panels start hidden in the markup; without script each tab is a link.
    setExpanded(toggle, false);
    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      for (const other of openToggles()) setExpanded(other, false);
      setExpanded(toggle, open);
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const toggle of openToggles()) {
      setExpanded(toggle, false);
      toggle.focus();
    }
    for (const menu of openDetails()) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    }
  });
  header.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    // Pointer interaction without a focus target is left to the click handler.
    if (!(next instanceof Node)) return;
    for (const toggle of openToggles())
      if (toggle.parentElement?.contains(next) !== true)
        setExpanded(toggle, false);
    for (const menu of openDetails())
      if (!menu.contains(next)) menu.open = false;
  });
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    for (const toggle of openToggles())
      if (toggle.parentElement?.contains(target) !== true)
        setExpanded(toggle, false);
    for (const menu of openDetails())
      if (!menu.contains(target)) menu.open = false;
  });
}

function startDrawer(header: HTMLElement, sidebar: HTMLElement | null): void {
  const html = document.documentElement;
  const toggle = header.querySelector<HTMLButtonElement>(
    ".stormSiteMenuToggle",
  );
  const drawer = header.querySelector<HTMLDialogElement>(".stormSiteDrawer");
  const drawerHost = header.querySelector<HTMLElement>(
    "[data-storm-drawer-sidebar]",
  );
  const close = header.querySelector<HTMLButtonElement>(
    "[data-storm-menu-close]",
  );
  if (!toggle || !drawer || !drawerHost || !close)
    throw new Error("Missing Storm mobile navigation");
  for (const disclosure of drawer.querySelectorAll<HTMLButtonElement>(
    ".stormSiteDrawerToggle",
  )) {
    // Menus start as the markup declares: collapsed, except the current
    // surface's own sections, which start open as on the forum.
    setExpanded(
      disclosure,
      disclosure.getAttribute("aria-expanded") === "true",
    );
    disclosure.addEventListener("click", () => {
      setExpanded(
        disclosure,
        disclosure.getAttribute("aria-expanded") !== "true",
      );
    });
  }
  const sidebarPosition = document.createComment("Site sidebar");
  if (sidebar) sidebar.before(sidebarPosition);
  const compact = matchMedia(
    header.dataset["stormMasthead"] === "none"
      ? compactQueryWithoutMasthead
      : compactQuery,
  );
  const restoreSidebar = () => {
    if (drawer.open) return;
    if (sidebar) sidebarPosition.after(sidebar);
    delete html.dataset["stormMenuOpen"];
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus();
  };
  const closeDrawer = () => {
    drawer.close();
    restoreSidebar();
  };
  toggle.addEventListener("click", () => {
    if (!compact.matches) return;
    const account = header.querySelector("[data-storm-account]");
    const drawerAccount = drawer.querySelector("[data-storm-drawer-account]");
    if (drawerAccount)
      drawerAccount.replaceChildren(
        ...Array.from(account?.querySelectorAll("a") ?? [], (link) =>
          link.cloneNode(true),
        ),
      );
    if (sidebar) drawerHost.append(sidebar);
    drawer.showModal();
    drawer.scrollTop = 0;
    toggle.setAttribute("aria-expanded", "true");
    html.dataset["stormMenuOpen"] = "";
  });
  close.addEventListener("click", closeDrawer);
  drawer.addEventListener("close", restoreSidebar);
  drawer.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDrawer();
  });
  drawer.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest("a[href]")) {
      closeDrawer();
      return;
    }
    if (target !== drawer) return;
    const bounds = drawer.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      closeDrawer();
  });
  drawer.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      // Close the drawer even when focus is in a nested navigation disclosure.
      event.stopPropagation();
    }
    if (event.key === "Tab") trapFocus(drawer, event);
  });
  compact.addEventListener("change", () => {
    if (!compact.matches && drawer.open) closeDrawer();
  });
}

function trapFocus(drawer: HTMLDialogElement, event: KeyboardEvent): void {
  // checkVisibility() also rejects links inside closed disclosures, which keep
  // layout boxes under content-visibility: hidden.
  const controls = [
    ...drawer.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), summary, [tabindex="0"]',
    ),
  ].filter((element) => element.checkVisibility());
  const first = controls[0];
  const last = controls.at(-1);
  if (last && event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (first && !event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/** Closes the footer's appearance picker on Escape and on outside clicks. */
export function startAppearancePicker(): void {
  for (const picker of document.querySelectorAll<HTMLDetailsElement>(
    ".stormThemeControl",
  )) {
    picker.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      picker.open = false;
      picker.querySelector("summary")?.focus();
    });
    document.addEventListener("click", (event) => {
      if (event.target instanceof Node && !picker.contains(event.target)) {
        picker.open = false;
      }
    });
  }
}
