# Shared Storm theme

`catalog.json` owns the forum and player docs calendar, palettes, logo variants,
scenery, garlands, and festival effects. Generate it and the SVG variants from
`seed-catalog.json` with `bun run generate`; `bun run build` verifies generated
output and bundles the browser adapter. TypeScript and XenForo validate the same
language-neutral catalog.

The browser adapter follows System appearance by default and saves explicit
appearance, theme, and effects preferences through the forum's native style
handler. The shared cookie uses the apex domain in production. Reduced motion
disables effects; seasonal themes have no falling particles.

`#storm-theme-root` names its surface with `data-storm-surface`: `forum`
(the default) keeps XenForo's native chrome, while `docs`, `stats`, `account`
and `livemap` are standalone sites. A standalone root may sync locally or with the
forum, shows the forum account when it syncs with the forum (dispatching a
`storm:viewer-loaded` `CustomEvent` with `{ viewer, links }` on `document` on
each load), and receives `data-theme`, `color-scheme`, scenery variables,
logos, `theme-color`, and `--storm-*` palette tokens from the adapter. Setting
`data-storm-effects="off"` on `#storm-theme-root` suppresses falling festival
particles while still syncing palettes, logos, and preferences.

`docs`, `stats` and `account` load `styles.css` then `site.css`, which owns the shared
`.stormSite*` page frame, fixed scenery backdrop (`body::before`), masthead,
navigation, sidebar blocks, footer, compact drawer, and the `.stormSkipLink`
skip link. Its values and breakpoints are measured from the forum's rendered
chrome: the tab row gives way to the menu button and drawer at 650px, and the
sidebar drops below the content at 900px. `livemap` is a full-bleed WebGL canvas:
its current design loads only `styles.css`, and its preview adds `site.css` for
the header and hides the scenery itself.

`startSiteHeader` from `./site-header` wires the shared header: the split tab
menus (the caret button toggles its panel; Escape, an outside click, or focus
leaving closes it), account menus, and the drawer. Like the forum, only the
navigation row sticks: the masthead scrolls away above it, the header gains
`data-storm-stuck` and the forum's shadow once it has, and the section bar
(`.stormSiteSubNav`) sits after the sticky `.stormSitePageHeader` so it
scrolls away. It publishes the sticky navigation height as `--storm-nav-height`
on `<html>`, which `site.css` uses as scroll padding so focused and linked
targets clear the header; `onResize` also reports that height for
site-specific offsets. The forum allows theme API requests from
`docs.ts-mc.net`, `stats.ts-mc.net`, and `livemap.ts-mc.net`.

`navigation.json` is the one tab list every Storm site shows: Home, LiveMap,
Docs, Stats, then the forum's Forums, What's new, and Members with their guest
menu entries. `renderSiteNavigation` from `./navigation` validates it and
renders the static tab row and drawer list for `docs` (Starlight's header) and
`stats` (a Vite `transformIndexHtml` step), so the chrome exists before any
client framework mounts. A surface may pass its own `sections` (id, title and
a path on the surface): the drawer then lists them under the surface's row,
expanded, as the forum's off-canvas menu lists the current tab's section
links, each marked `data-storm-section="<id>"` for the surface's client.
Its `tabs` follow its own tab, for a page only that surface lists.
Without `sections` and `tabs` the output is unchanged. `account` has no tab, so
it takes neither and no tab is current. The forum's configuration creates its Storm tabs from
the same file, and its integration test checks every tab and menu entry,
including XenForo's native ones, against it. Change the list there, not in a
consumer.

`renderSiteChrome` from `./chrome` fills a page's whole static frame at build
time: the head, header, drawer and footer that Stats and the account site share,
with the site's own account links, search link and footer line. Its HTML is in
`src/chrome/` and imported as `?raw`, so only Vite and Vitest can load it.
`initialPaletteCss` gives the season's first-paint palette, and `allPalettesCss`
every theme's, for a page that runs no script. The server of such a page reads the
saved choice with `savedPreferences`. The site must serve
this package's `assets` at `/storm/`. A site with `sync: "local"` keeps its own
appearance cookie, and starts from the forum's until someone chooses there.

`mountAppHeader` from `./chrome` is for a page that fills the window, such as
LiveMap. It builds the same header in the browser without the masthead, marked
`data-storm-masthead="none"`, which folds into the drawer at 960px. It moves the
page's `[data-storm-account]` into it, and returns the place for the page's own
search.

Footer appearance triggers show the saved choice in the forum's style-chooser
format ("The Storm · System · Follow calendar") through a
`[data-storm-preferences-label]` element that the adapter keeps current. Beside
it, the forum's quick appearance button (`.stormAppearanceToggle` controlling
a `.stormAppearanceMenu` of `[data-storm-appearance-option]` buttons) saves
only System, Light, or Dark through the same preference sync, and the adapter
marks the saved one with `aria-pressed`.

### React parts

`./react` has the parts Stats, Settings and LiveMap share, and `./react.css`
styles them. Import the stylesheet once, after `styles.css` and `site.css`.
Nothing else in the package imports either, so other consumers are unaffected.
The parts use only `--storm-*` tokens and need an ancestor `color-scheme`,
which the adapter sets.

| Part                          | Use                                                                   |
| ----------------------------- | --------------------------------------------------------------------- |
| `Panel`                       | A titled section; `flush` lets maps, tabs and tables reach its edges  |
| `StatTiles`                   | A row of figures                                                      |
| `BarList`                     | Labelled bars; `ranked` numbers them                                  |
| `DataTable`                   | A table; the caller sorts the rows and `onSort` reports header clicks |
| `Tabs`                        | Links when the items have `href`, otherwise keyboard tabs and a panel |
| `Select`                      | The browser's `<select>`, styled where `base-select` works            |
| `Tooltip`                     | Text for one control, on hover, keyboard focus and tap                |
| `TooltipGroup`, `tooltipMark` | One tooltip and one tab stop for many marks, read with arrow keys     |
| `PinnedMap`                   | A still map with pins and outlines in map units                       |
| `Carousel`                    | Slides that move only when asked                                      |

Icons are nodes the caller passes, and are always decorative. Never use the
`title` attribute for a tooltip. A chart spreads `tooltipMark` on each point:

```tsx
<TooltipGroup label="Hours played each day">
  <svg viewBox="0 0 100 30">
    <rect
      {...tooltipMark("Dec 8: 5 hours")}
      x="0"
      y="10"
      width="8"
      height="20"
    />
  </svg>
</TooltipGroup>
```

Links are plain `<a>` elements unless the site wraps its tree in
`StormLinkProvider` with its router's link.

Base UI provides `Tabs` and the tooltip bubble's position and dismissal.
`Select` is native by choice, and Base UI has no carousel, table or map.

`bun run test:browser` runs the parts' browser and axe tests, which cover every
theme in both modes. A site built on this package uses
`testing/browser-config.ts` for its own browser tests, and `expectAccessible`
from `testing/accessibility.ts` for axe. `mountPageShell` puts a site's real page
HTML in the test document, and `failOnConsoleErrors` fails a test that logs one.

### Breadcrumbs

`site.css` styles the forum's `.p-breadcrumbs` panel. Like the forum, the
trail lists only the page's ancestors, in order; the current page is the
heading below it, not a crumb. Surfaces render it as the first child of the
main column, and the last item is the immediate parent:

```html
<nav class="stormSiteBreadcrumbs" aria-label="Breadcrumb">
  <ol>
    <li><a href="https://docs.ts-mc.net/">Docs</a></li>
    <li><a href="/survival/">Survival and worlds</a></li>
  </ol>
</nav>
```

Do not add the current page or `aria-current`. CSS draws a chevron after
every item, including the last, which points at the page heading; items are
italic and the last one is bold. Leave the trail out when a page has no
ancestors, such as a site's home page. At 480px and narrower, CSS shows only
the last item, as "‹ parent", so keep the immediate parent last.

`renderCard` produces deterministic 1200×630 PNGs using Satori, Resvg, local fonts,
and owned artwork. The public forum endpoint chooses the operator's calendar
theme independently of visitor preferences, checks guest visibility, and caches
cards by content and renderer/artwork revision. `docs.json` lists public player
documentation paths and titles; its test checks the actual Markdown pages.
Both test tasks hash those external pages. Verification explicitly selects the
theme tests for page edits because the docs already depend on this theme, so a
reverse workspace dependency would create a cycle.

## Seasonal calendar

`@shepherdjerred/storm-theme/seasonal-calendar` holds the event calendar logic
that Docs and Stats share: Pacific calendar days, month grids, events that span
New Year, and date labels. The event data stays in The Storm's `seasonal.yml`.

## Original branding

`assets/logo.svg` is the original cloud wordmark. `assets/brand/` holds the
archived cloud TS mark, classic outlined favicon, animated advertising banner,
and selected photographs. Its README records the original files and dates.
Keep those masters intact. Seasonal logo colors and site scenery continue to
come from the catalog; social cards use the real archived `assets/spawn.jpg`.

`bun run generate` renders the square icons, PNG wordmark, social cards and
content-derived artwork revision. `bun run build` checks those exports before
bundling. The forum and docs include the revision in public share-image URLs,
and the forum includes it in its image-cache identity. Platform-specific files
under The Storm's server and promotion packages are exports of these masters.

## Pixel art

`assets/icons/` holds The Storm's own 16x16 drawings and `assets/items/` holds
Minecraft item pictures and the full item sheet. Import `./art` to
look them up; `assets/README.md` records who owns what.
