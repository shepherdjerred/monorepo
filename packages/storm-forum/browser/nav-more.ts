// Between the 650px off-canvas breakpoint and the full desktop width, XenForo
// clips tabs that do not fit behind a horizontal scroll arrow. Docs and stats
// fold them into "More" instead. This folds trailing tabs into a native
// XenForo menu, so the keyboard handling in keyboard.ts applies to it too.
// Without JavaScript the native scroller still reaches every tab.
const moreMarkup =
  '<li><div class="p-navEl" data-has-children="true">' +
  '<a class="p-navEl-link p-navEl-link--menuTrigger" data-xf-click="menu" data-menu-pos-ref="< .p-navEl" role="button" tabindex="0" aria-expanded="false" aria-haspopup="true">More</a>' +
  '<div class="menu menu--structural" data-menu="menu" aria-hidden="true"><div class="menu-content"></div></div>' +
  "</div></li>";

function indentDepth(row: Element): number {
  const match = /\bu-indentDepth(\d+)\b/.exec(row.className);
  return match?.[1] === undefined ? 0 : Number(match[1]);
}

function menuRow(source: Element, depth: number): HTMLElement {
  const href = source.getAttribute("href");
  if (href === null) {
    // A tab that only opens a menu labels its group.
    const label = document.createElement("div");
    label.className = "menu-header menu-header--small";
    label.textContent = source.textContent.trim();
    return label;
  }
  const row = document.createElement("a");
  row.className = `menu-linkRow u-indentDepth${String(depth)}`;
  row.href = href;
  for (const name of ["target", "rel"]) {
    const value = source.getAttribute(name);
    if (value !== null) row.setAttribute(name, value);
  }
  row.textContent = source.textContent.trim();
  return row;
}

// XenForo moves a menu to <body> once it has opened; its click handler keeps
// the reference, as XenForo's own off-canvas builder relies on.
function tabMenu(navEl: Element): Element | null {
  const inline = navEl.querySelector("[data-menu]");
  if (inline) return inline;
  const trigger = navEl.querySelector('[data-xf-click~="menu"]');
  if (!trigger) return null;
  return XF.DataStore.get(trigger, "xf-click-handlers")?.["menu"]?.menu ?? null;
}

function menuRows(tab: Element): HTMLElement[] {
  const navEl = tab.querySelector(".p-navEl");
  const link = navEl?.querySelector(".p-navEl-link");
  if (!navEl || !link) throw new Error("Unexpected XenForo navigation tab");
  const head = menuRow(link, 0);
  head.classList.add("stormNavMore-tab");
  const children = [
    ...(tabMenu(navEl)?.querySelectorAll(".menu-linkRow") ?? []),
  ];
  return [head, ...children.map((row) => menuRow(row, indentDepth(row) + 1))];
}

export function startNavMore(): void {
  const inner = document.querySelector<HTMLElement>(".p-nav-inner");
  const scroller = inner?.querySelector(".p-nav-scroller");
  const scroll = scroller?.querySelector<HTMLElement>(".hScroller-scroll");
  const list = scroll?.querySelector(".p-nav-list");
  if (!inner || !scroller || !scroll || !list)
    throw new Error("Missing XenForo primary navigation");
  // A separate list outside .js-offCanvasNavSource keeps XenForo's tab styling
  // without the off-canvas builder copying More into the mobile menu.
  const more = document.createElement("ul");
  more.className = "p-nav-list stormNavMore";
  more.hidden = true;
  const parsed = new DOMParser().parseFromString(moreMarkup, "text/html");
  more.replaceChildren(
    ...[...parsed.body.childNodes].map((node) =>
      document.importNode(node, true),
    ),
  );
  scroller.after(more);
  const trigger = more.querySelector(".p-navEl-link");
  const menu = more.querySelector(".menu");
  const content = more.querySelector(".menu-content");
  if (!trigger || !menu || !content) throw new Error("Invalid More menu");
  let folded = "";

  const update = () => {
    const tabs = [...list.querySelectorAll<HTMLElement>(":scope > li")];
    for (const tab of tabs) delete tab.dataset["stormFolded"];
    const fold: HTMLElement[] = [];
    // The scroller is not rendered at the off-canvas breakpoint.
    const overflowing = () => scroll.scrollWidth > scroll.clientWidth;
    if (scroll.getClientRects().length > 0 && overflowing()) {
      more.hidden = false;
      inner.dataset["stormNavMore"] = "";
      // Fold from the end, always keeping the selected tab in the row.
      const candidates = tabs
        .filter((tab) => !tab.querySelector(".p-navEl.is-selected"))
        .reverse();
      for (const tab of candidates) {
        if (!overflowing()) break;
        tab.dataset["stormFolded"] = "";
        fold.unshift(tab);
      }
    }
    if (fold.length === 0) {
      more.hidden = true;
      delete inner.dataset["stormNavMore"];
    }
    const signature = fold.map((tab) => tabs.indexOf(tab)).join(",");
    if (signature === folded) return;
    folded = signature;
    if (trigger.classList.contains("is-menuOpen"))
      XF.trigger(menu, "menu:close");
    content.replaceChildren(...fold.flatMap((tab) => menuRows(tab)));
    // Lets XenForo's scroller hide its now-unneeded arrow.
    XF.layoutChange();
  };

  // Observe only elements whose size this never changes, so a fold cannot
  // re-trigger its own observer.
  const observer = new ResizeObserver(() => {
    update();
  });
  for (const element of [
    inner,
    inner.querySelector(".p-nav-opposite"),
    inner.querySelector(".p-nav-smallLogo"),
  ])
    if (element) observer.observe(element);
  // Tab widths change when a web font finishes loading.
  document.fonts.addEventListener("loadingdone", update);
}
