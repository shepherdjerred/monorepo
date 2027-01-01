import { z } from "zod";
import navigation from "#data/navigation.json";

const TitleSchema = z.string().min(1);
// Forum-relative paths start with "/"; other sites are absolute https URLs.
const HrefSchema = z.union([
  z.string().regex(/^\/(?!\/)/),
  z.url({ protocol: /^https$/ }),
]);
const ItemSchema = z
  .object({
    id: z.string().regex(/^[a-z]+$/i),
    title: TitleSchema,
    href: HrefSchema,
  })
  .strict();
const TabSchema = z
  .object({
    id: z.string().regex(/^[a-z]+$/i),
    title: TitleSchema,
    href: HrefSchema,
    /** XenForo route the forum's managed tab links through. */
    forumRoute: z.string().min(1).optional(),
    /** Standalone surface this tab is the home of. */
    surface: z.enum(["docs", "stats", "livemap"]).optional(),
    /** XenForo's own entry; the forum's configuration manages the others. */
    native: z.literal(true).optional(),
    /** Folds into "More" on narrower desktops, as the forum's scroller clips it. */
    secondary: z.literal(true).optional(),
    items: z.array(ItemSchema).min(1).optional(),
  })
  .strict();

export const NavigationSchema = z
  .object({ schemaVersion: z.literal(1), tabs: z.array(TabSchema).min(1) })
  .strict()
  .superRefine((value, context) => {
    const ids = value.tabs.flatMap((tab) => [
      tab.id,
      ...(tab.items ?? []).map((item) => item.id),
    ]);
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: "custom",
        message: "Navigation ids must be unique",
      });
    for (const surface of ["docs", "stats", "livemap"] as const)
      if (value.tabs.filter((tab) => tab.surface === surface).length !== 1)
        context.addIssue({
          code: "custom",
          message: `Exactly one tab must own ${surface}`,
        });
  });

export type StormNavigation = z.infer<typeof NavigationSchema>;
export type StormNavigationTab = StormNavigation["tabs"][number];

/** Shared Storm navigation, in the order every Storm site shows it. */
export const stormNavigation: StormNavigation =
  NavigationSchema.parse(navigation);

/** One of the current surface's own sections, linked relative to it. */
export type SiteSection = {
  readonly id: string;
  readonly title: string;
  /** Path on the surface itself, e.g. "/players". */
  readonly href: string;
};

type SiteNavigationOptions = {
  /**
   * Surface rendering the chrome; its tab links to "/" and is current.
   * `account` has no tab, so nothing is.
   */
  surface: "docs" | "stats" | "livemap" | "account";
  /** Forum origin that forum-relative paths resolve against. */
  forum: string;
  /** Omit the forum's own menus while the forum is not live. */
  forumMenus: boolean;
  /**
   * The surface's own section links. The drawer lists them under the
   * surface's row, expanded, as the forum's off-canvas menu lists the
   * current tab's section links; each carries `data-storm-section` with its
   * id. Without them the surface's row is a plain link.
   */
  sections?: readonly SiteSection[];
  /**
   * Pages of the surface with a tab of their own, directly after its tab.
   * For a tab only this surface shows; shared tabs belong in navigation.json.
   */
  tabs?: readonly SiteSection[];
};

export type SiteNavigationMarkup = {
  /** Children of the desktop `nav.stormSiteNav`. */
  tabs: string;
  /** Children of the compact drawer's `nav.stormSiteDrawerNav`. */
  drawer: string;
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const caret =
  '<svg width="8" height="5" viewBox="0 0 8 5" aria-hidden="true"><path d="M0 0h8L4 5z" fill="currentColor"/></svg>';
const chevron =
  '<svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true"><path d="m2 4.5 4.5 4.5L11 4.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

function toggle(
  id: string,
  label: string,
  icon: string,
  look: { readonly className: string; readonly expanded?: boolean },
): string {
  const { className, expanded = false } = look;
  return `<button type="button" class="${className}" aria-expanded="${String(expanded)}" aria-controls="${id}" aria-label="${escapeHtml(label)}">${icon}</button>`;
}

const SECTION_ID = /^[a-z][a-z0-9-]*$/i;
const SECTION_HREF = /^\/(?!\/)/;

function sectionLinks(sections: readonly SiteSection[]): string {
  if (new Set(sections.map((section) => section.id)).size !== sections.length)
    throw new Error("Storm navigation section ids must be unique");
  return sections
    .map((section) => {
      if (!SECTION_ID.test(section.id) || !SECTION_HREF.test(section.href))
        throw new Error(`Invalid Storm navigation section ${section.id}`);
      return `<a href="${escapeHtml(section.href)}" data-storm-section="${section.id}">${escapeHtml(section.title)}</a>`;
    })
    .join("");
}

/**
 * Renders the shared tab row and drawer list for a standalone surface. The
 * markup is static so the browser adapter and `startSiteHeader` find it before
 * any client framework mounts.
 */
export function renderSiteNavigation(
  options: SiteNavigationOptions,
): SiteNavigationMarkup {
  const forum = new URL(options.forum);
  if (forum.pathname !== "/" || forum.search !== "" || forum.hash !== "")
    throw new Error("Storm navigation needs a forum origin");
  const resolve = (href: string) =>
    href.startsWith("/") ? new URL(href, forum).href : href;
  const tabs = stormNavigation.tabs.filter(
    (tab) => options.forumMenus || tab.items === undefined,
  );
  if (options.sections?.length === 0)
    throw new Error("Storm navigation sections must not be empty");
  if (options.surface === "account") {
    if (options.sections !== undefined || options.tabs !== undefined)
      throw new Error("The account surface has no tab to put sections under");
  } else if (!tabs.some((tab) => tab.surface === options.surface))
    throw new Error(`Storm navigation has no ${options.surface} tab`);
  const link = (tab: StormNavigationTab) =>
    tab.surface === options.surface
      ? `<a href="/" aria-current="page">${escapeHtml(tab.title)}</a>`
      : `<a href="${escapeHtml(resolve(tab.href))}">${escapeHtml(tab.title)}</a>`;
  const entries = (tab: StormNavigationTab) =>
    (tab.items ?? [])
      .map(
        (item) =>
          `<a href="${escapeHtml(resolve(item.href))}">${escapeHtml(item.title)}</a>`,
      )
      .join("");

  const withOwnTabs = (tab: StormNavigationTab, markup: string) =>
    tab.surface === options.surface && options.tabs !== undefined
      ? markup + sectionLinks(options.tabs)
      : markup;

  const desktop = tabs.map((tab) => {
    if (tab.items === undefined) return withOwnTabs(tab, link(tab));
    const id = `storm-nav-${tab.id}`;
    return `<div class="stormSiteNavEl${tab.secondary ? " stormSiteSecondary" : ""}">${link(tab)}${toggle(id, `${tab.title} menu`, caret, { className: "stormSiteNavToggle" })}<div class="stormNavMenu" id="${id}" hidden>${entries(tab)}</div></div>`;
  });
  const secondary = tabs.filter((tab) => tab.secondary);
  if (secondary.length > 0)
    desktop.push(
      `<div class="stormSiteNavEl stormSiteMore"><button type="button" class="stormSiteNavToggle stormSiteNavMoreToggle" aria-expanded="false" aria-controls="storm-nav-more">More${caret}</button><div class="stormNavMenu" id="storm-nav-more" hidden>${secondary
        .map(
          (tab) =>
            `<a class="stormNavMenuHeading" href="${escapeHtml(resolve(tab.href))}">${escapeHtml(tab.title)}</a>${entries(tab)}`,
        )
        .join("")}</div></div>`,
    );

  const drawer = tabs.map((tab) => {
    if (tab.surface === options.surface && options.sections !== undefined) {
      const id = `storm-drawer-${tab.id}`;
      return withOwnTabs(
        tab,
        `<div class="stormSiteDrawerEl"><div class="stormSiteDrawerRow">${link(tab)}${toggle(id, `${tab.title} menu`, chevron, { className: "stormSiteDrawerToggle", expanded: true })}</div><div class="stormSiteDrawerSub" id="${id}">${sectionLinks(options.sections)}</div></div>`,
      );
    }
    if (tab.items === undefined) return withOwnTabs(tab, link(tab));
    const id = `storm-drawer-${tab.id}`;
    return `<div class="stormSiteDrawerEl"><div class="stormSiteDrawerRow">${link(tab)}${toggle(id, `${tab.title} menu`, chevron, { className: "stormSiteDrawerToggle" })}</div><div class="stormSiteDrawerSub" id="${id}" hidden>${entries(tab)}</div></div>`;
  });
  return { tabs: desktop.join(""), drawer: drawer.join("") };
}
