export type SiteHeaderOptions = {
  /** Page sidebar moved into the compact drawer while it is open. */
  sidebar: HTMLElement | null;
  /** Receives the navigation height below the masthead whenever the header resizes. */
  onResize?: (navigationHeight: number) => void;
};

/**
 * Wires a standalone surface's `.stormSiteHeader`: the sticky masthead offset,
 * the `--storm-nav-height` scroll padding, closing its menus on Escape, outside
 * clicks, and focus leaving them, and the compact drawer.
 */
export function startSiteHeader(
  header: HTMLElement,
  options: SiteHeaderOptions,
): void {
  const html = document.documentElement;
  new ResizeObserver(() => {
    const masthead = header.querySelector<HTMLElement>(".stormSiteTop");
    if (!masthead) throw new Error("Missing Storm masthead");
    // The header's 3px top border scrolls away with the masthead.
    const mastheadHeight = masthead.getBoundingClientRect().height + 3;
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
  // Header menus, not the drawer's in-place disclosures.
  const openMenus = () =>
    [...header.querySelectorAll<HTMLDetailsElement>("details[open]")].filter(
      (menu) => !menu.closest(".stormSiteDrawer"),
    );
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const menu of openMenus()) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    }
  });
  header.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    // Pointer interaction without a focus target is left to the click handler.
    if (!(next instanceof Node)) return;
    for (const menu of openMenus()) {
      if (!menu.contains(next)) menu.open = false;
    }
  });
  document.addEventListener("click", (event) => {
    for (const menu of header.querySelectorAll("details[open]")) {
      if (
        menu instanceof HTMLDetailsElement &&
        event.target instanceof Node &&
        !menu.contains(event.target)
      )
        menu.open = false;
    }
  });
  startDrawer(header, options.sidebar);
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
  const sidebarPosition = document.createComment("Site sidebar");
  if (sidebar) sidebar.before(sidebarPosition);
  const compact = matchMedia("(max-width: 800px)");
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
