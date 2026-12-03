# `@shepherdjerred/console-ui`

The one look of the ops consoles — Hub (`alert-dashboard`), Delivery
(`delivery`), Tracker (`tracker`), Errors (`errors`), Mail (`mail`), Flags
(`flags`), Feeds (`feeds`), Go link (`golink`), Charts (`charts/client`) and
CI cache (`ci-cache/client`) — and the colour source for the ops emails.

It ships a stylesheet, small router-agnostic React components, a token file,
and the conformance scan every console runs. Apps keep their own data,
routing and page logic.

## What belongs here

A piece goes into console-ui when **two or more consoles need the job**, or
when it **settles how the design handles a job the mockup never drew**
(detail pages, forms, dialogs, empty and loading states). A widget only one
app needs stays in that app — Tracker's board, Delivery's pipeline graph,
Hub's signal list — but it is built only from shared tokens and shared
pieces. The per-app scan below enforces the second half.

The panel (`.ui-panel`) is a flex column, so a page's `main` can take `flex: 1` and fill its height.

The layout rule: the shell's inset panel is the only card. A page is a
`HeaderBar`, then a `FigureStrip`, then `Section`s divided by hairlines; the
panel's `main` has no padding and every block is full-bleed.

## Consumption

```tsx
import "@shepherdjerred/console-ui/styles/index.css";
import {
  ConsoleShell,
  createThemeStore,
  HeaderBar,
  SidebarGroup,
  SidebarItem,
} from "@shepherdjerred/console-ui";

const theme = createThemeStore(); // the shared `ops-theme` key

<ConsoleShell
  app={{ label: "Hub", mark: "H" }}
  apps={consoles}
  theme={theme}
  palette={{ store: paletteStore, label: "Search and commands" }}
  nav={(close) => (
    <SidebarGroup label="Ops">
      <SidebarItem
        href="/"
        label="Home"
        icon={HouseIcon}
        renderLink={({ href, ...props }) => (
          <NavLink to={href} onClick={close} {...props} />
        )}
      />
    </SidebarGroup>
  )}
>
  <main id="main">
    <HeaderBar title="Home" />
  </main>
</ConsoleShell>;
```

The package exports TypeScript source (`"./*": "./src/*"`), so consumers build
it with their own Vite pipeline. `@shepherdjerred/console-ui/tokens.json`
exports the raw tokens and `@shepherdjerred/console-ui/testing` the scan.

## Components

| Export                                   | Renders                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ConsoleShell`                           | The whole frame: skip link, sidebar (`AppSwitcher`, palette button, the `nav` you declare once, `sidebarFooter` (a node, or a function of the drawer's `close`), optional `sidebarActions` (desktop header actions, like `topBarActions` on a phone), `ThemeRow`) beside the panel, and below 900px a top bar whose drawer holds the same `nav`.                                                                                                            |
| `ShellFrame`                             | Sidebar beside the inset panel; `ConsoleShell` uses it. The document scrolls; the panel never does.                                                                                                                                                                                                                                                                                                                                                         |
| `Sidebar`, `SidebarGroup`, `SidebarItem` | `<aside>` with a named `<nav>`; labelled lists of 30px `<li><a>` rows with icon, count and `aria-current`. `renderLink` lets a router draw the `a`.                                                                                                                                                                                                                                                                                                         |
| `AppSwitcher`                            | Workspace button opening a Base UI menu of `{ label, url, group }` links, same tab.                                                                                                                                                                                                                                                                                                                                                                         |
| `HeaderBar`                              | 48px bar: optional `lead` (back link, breadcrumb), the 15px `<h1>` (`titleId`, `focusOnMount` for focus after navigation; `titleAs="p"` when the page draws its own `h1`), `tabs`, muted `meta` after the tabs, `actions` pinned right. Wraps at phone width.                                                                                                                                                                                               |
| `Tabs`                                   | Underlined view filter: a radio group with one tab stop and arrow, Home and End keys. An option can be `disabled` (unselectable, skipped by the keys). Works in a `HeaderBar` and in a `.ui-toolbar`.                                                                                                                                                                                                                                                       |
| `NavTabs`                                | Route tabs with the same look: a named `<nav>` of `{ href, label, count?, current }` links; `renderLink` for routers.                                                                                                                                                                                                                                                                                                                                       |
| `FigureStrip`                            | A `<dl>` of headline figures split by hairlines; `label`, `layout` (`row` or `wrap`), `Figure.href`, and a glyph on warning, error and unknown figures.                                                                                                                                                                                                                                                                                                     |
| `Section`                                | A titled block (`title`, `count`, `actions`, `footer`, `headingLevel`, `id`) labelled by its heading. Put two or more in `.ui-columns` to place them side by side.                                                                                                                                                                                                                                                                                          |
| `Banner`                                 | A quiet full-bleed row: severity glyph and word, text, `actions`; optional live `role`.                                                                                                                                                                                                                                                                                                                                                                     |
| `State`                                  | The loading, empty or error line where content would be (`kind`, `children`, `action`); announced as `status` or `alert`.                                                                                                                                                                                                                                                                                                                                   |
| `Dialog`, `DialogClose`                  | Base UI modal: `title`, `description`, body, optional `actions` (a form ends in its own), `size` (`sm`/`md`/`lg`, or `xl` for a record over its list, full screen on a phone), controlled `open` or a `trigger`. The title row stays in view while it scrolls. Native `<dialog class="ui-dialog">` with the `ui-dialog-*` parts looks the same.                                                                                                             |
| `StatusGlyph`                            | 14px severity glyph plus its word; `label` may be rich content, `icon` swaps the glyph (running, queued), `hideLabel` keeps the word for screen readers only.                                                                                                                                                                                                                                                                                               |
| `Chip`                                   | 22px bordered chip: a tag (`children`) or a `label`/`value` metric, optional `severity`, `href` and `external` (new tab plus the external icon). No margin; group chips in `.ui-chips`.                                                                                                                                                                                                                                                                     |
| `Button`                                 | Base UI button, 28px with a pressable edge; `variant` is `default`, `primary` or `danger`. For links use `ButtonLink`.                                                                                                                                                                                                                                                                                                                                      |
| `ButtonLink`                             | A real `<a href>` with the `ui-btn` look and the same `variant`s; `render={<Link to="…" />}` for router links. No `role="button"`.                                                                                                                                                                                                                                                                                                                          |
| `IconButton`                             | Icon-only button; `label` is required and becomes its accessible name.                                                                                                                                                                                                                                                                                                                                                                                      |
| `SearchField`                            | 28px search input on the field look with a leading icon and hidden label; `ref` reaches the input.                                                                                                                                                                                                                                                                                                                                                          |
| `Field`                                  | Label, control, hint and error wired with `id`, `aria-describedby` and `aria-invalid`; `stacked` or `inline`.                                                                                                                                                                                                                                                                                                                                               |
| `Meter`                                  | `role="meter"` 64px bar with its figure; values past `max` fill the bar.                                                                                                                                                                                                                                                                                                                                                                                    |
| `ThemeRow`                               | Sidebar row cycling system → light → dark.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `CommandPalette` and friends             | `createCommandPaletteStore` (binds ⌘K/Ctrl+K), `CommandPalette` (the modal), `CommandPaletteSearch` (combobox over grouped options), `CommandPaletteButton`, `isCommandPaletteShortcut`. The app supplies `sections` and `onSelect`.                                                                                                                                                                                                                        |
| `ICONS`, `THEME_ICON`                    | One lucide icon per meaning: refresh, copy, copied, close, menu, search, add, back, external, delete, expand, collapse and the three theme icons. Severity glyphs are `SEVERITY_ICON`.                                                                                                                                                                                                                                                                      |
| `createThemeStore`                       | Theme preference under the shared `ops-theme` key, reflected as `html[data-theme]`, with `theme-color` metas kept equal to the `bg` token. Works without a DOM (in memory).                                                                                                                                                                                                                                                                                 |
| `BREAKPOINTS`, `SIDEBAR_QUERY`           | The breakpoint numbers (`phone` 600, `sidebar` 900) and the media query scripts use.                                                                                                                                                                                                                                                                                                                                                                        |
| Export                                   | Renders                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------                                                                                                                                                                                                                        |
| `ConsoleShell`                           | The whole frame: skip link, sidebar (`AppSwitcher`, palette button, the `nav` you declare once, `sidebarFooter`, optional `sidebarActions` (desktop header actions, like `topBarActions` on a phone), `ThemeRow`) beside the panel, and below 900px a top bar whose drawer holds the same `nav`.                                                                                                                                                            |
| `ShellFrame`                             | Sidebar beside the inset panel; `ConsoleShell` uses it. The document scrolls; the panel never does.                                                                                                                                                                                                                                                                                                                                                         |
| `Sidebar`, `SidebarGroup`, `SidebarItem` | `<aside>` with a named `<nav>`; labelled lists of 30px `<li><a>` rows with icon, count and `aria-current`. `renderLink` lets a router draw the `a`.                                                                                                                                                                                                                                                                                                         |
| `AppSwitcher`                            | Workspace button opening a Base UI menu of `{ label, url, group }` links, same tab.                                                                                                                                                                                                                                                                                                                                                                         |
| `HeaderBar`                              | 48px bar: optional `lead` (back link, breadcrumb), the 15px `<h1>` (`titleId`, `focusOnMount` for focus after navigation), `tabs`, muted `meta`, `actions`. Wraps at phone width.                                                                                                                                                                                                                                                                           |
| `Tabs`                                   | Underlined view filter: a radio group with one tab stop and arrow, Home and End keys. An option can be `disabled` (unselectable, skipped by the keys). Works in a `HeaderBar` and in a `.ui-toolbar`.                                                                                                                                                                                                                                                       |
| `NavTabs`                                | Route tabs with the same look: a named `<nav>` of `{ href, label, count?, current }` links; `renderLink` for routers.                                                                                                                                                                                                                                                                                                                                       |
| `FigureStrip`                            | A `<dl>` of headline figures split by hairlines; `label`, `layout` (`row` or `wrap`), `Figure.href`, and a glyph on warning, error and unknown figures.                                                                                                                                                                                                                                                                                                     |
| `Section`                                | A titled block (`title`, `count`, `actions`, `footer`, `headingLevel`, `id`) labelled by its heading. Put two or more in `.ui-columns` to place them side by side.                                                                                                                                                                                                                                                                                          |
| `Banner`                                 | A quiet full-bleed row: severity glyph and word, text, `actions`; optional live `role`.                                                                                                                                                                                                                                                                                                                                                                     |
| `State`                                  | The loading, empty or error line where content would be (`kind`, `children`, `action`); announced as `status` or `alert`.                                                                                                                                                                                                                                                                                                                                   |
| `Dialog`, `DialogClose`                  | Base UI modal: `title`, `description`, body, optional `actions` (a form ends in its own), `size` (`sm`/`md`/`lg`, or `xl` for a record over its list, full screen on a phone), controlled `open` or a `trigger`. The title row stays in view while it scrolls. Native `<dialog class="ui-dialog">` with the `ui-dialog-*` parts looks the same.                                                                                                             |
| `StatusGlyph`                            | 14px severity glyph plus its word; `label` may be rich content, `icon` swaps the glyph (running, queued), `hideLabel` keeps the word for screen readers only.                                                                                                                                                                                                                                                                                               |
| `Chip`                                   | 22px bordered chip: a tag (`children`) or a `label`/`value` metric, optional `severity` and `href`. No margin; group chips in `.ui-chips`.                                                                                                                                                                                                                                                                                                                  |
| `Button`                                 | Base UI button, 28px with a pressable edge; `variant` is `default`, `primary` or `danger`. For links use `ButtonLink`.                                                                                                                                                                                                                                                                                                                                      |
| `ButtonLink`                             | A real `<a href>` with the `ui-btn` look and the same `variant`s; `render={<Link to="…" />}` for router links. No `role="button"`.                                                                                                                                                                                                                                                                                                                          |
| `IconButton`                             | Icon-only button; `label` is required and becomes its accessible name.                                                                                                                                                                                                                                                                                                                                                                                      |
| `SearchField`                            | 28px search input on the field look with a leading icon and hidden label; `ref` reaches the input.                                                                                                                                                                                                                                                                                                                                                          |
| `Field`                                  | Label, control, hint and error wired with `id`, `aria-describedby` and `aria-invalid`; `stacked` or `inline`.                                                                                                                                                                                                                                                                                                                                               |
| `Meter`                                  | `role="meter"` 64px bar with its figure; values past `max` fill the bar.                                                                                                                                                                                                                                                                                                                                                                                    |
| `ThemeRow`                               | Sidebar row cycling system → light → dark.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `CommandPalette` and friends             | `createCommandPaletteStore` (binds ⌘K/Ctrl+K), `CommandPalette` (the modal), `CommandPaletteSearch` (combobox over grouped options), `CommandPaletteButton`, `isCommandPaletteShortcut`. The app supplies `sections` and `onSelect`.                                                                                                                                                                                                                        |
| `ICONS`, `THEME_ICON`                    | One lucide icon per meaning: refresh, copy, copied, close, menu, search, add, back, external, delete, expand, collapse, sortable, sortAscending, sortDescending and the three theme icons. Severity glyphs are `SEVERITY_ICON`.                                                                                                                                                                                                                             |
| `createThemeStore`                       | Theme preference under the shared `ops-theme` key, reflected as `html[data-theme]`, with `theme-color` metas kept equal to the `bg` token. Works without a DOM (in memory).                                                                                                                                                                                                                                                                                 |
| `BREAKPOINTS`, `SIDEBAR_QUERY`           | The breakpoint numbers (`phone` 600, `sidebar` 900) and the media query scripts use.                                                                                                                                                                                                                                                                                                                                                                        |
| Export                                   | Renders                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------                                                                                                                                        |
| `ConsoleShell`                           | The whole frame: skip link, sidebar (`AppSwitcher`, palette button, the `nav` you declare once, `sidebarFooter`, optional `sidebarActions` (desktop header actions, like `topBarActions` on a phone), `ThemeRow`) beside the panel, and below 900px a top bar whose drawer holds the same `nav`.                                                                                                                                                            |
| `ShellFrame`                             | Sidebar beside the inset panel; `ConsoleShell` uses it. The document scrolls; the panel never does.                                                                                                                                                                                                                                                                                                                                                         |
| `Sidebar`, `SidebarGroup`, `SidebarItem` | `<aside>` with a named `<nav>`; labelled lists of 30px `<li><a>` rows with icon, count and `aria-current`. `renderLink` lets a router draw the `a`.                                                                                                                                                                                                                                                                                                         |
| `AppSwitcher`                            | Workspace button opening a Base UI menu of `{ label, url, group }` links, same tab.                                                                                                                                                                                                                                                                                                                                                                         |
| `HeaderBar`                              | 48px bar: optional `lead` (back link, breadcrumb), the 15px `<h1>` (`titleId`, `focusOnMount` for focus after navigation), `tabs`, muted `meta`, `actions`. Wraps at phone width.                                                                                                                                                                                                                                                                           |
| `Tabs`                                   | Underlined view filter: a radio group with one tab stop and arrow, Home and End keys. An option can be `disabled` (unselectable, skipped by the keys). Works in a `HeaderBar` and in a `.ui-toolbar`.                                                                                                                                                                                                                                                       |
| `NavTabs`                                | Route tabs with the same look: a named `<nav>` of `{ href, label, count?, current }` links; `renderLink` for routers.                                                                                                                                                                                                                                                                                                                                       |
| `FigureStrip`                            | A `<dl>` of headline figures split by hairlines; `label`, `layout` (`row` or `wrap`), `Figure.href`, and a glyph on warning, error and unknown figures.                                                                                                                                                                                                                                                                                                     |
| `Section`                                | A titled block (`title`, `count`, `actions`, `footer`, `headingLevel`, `id`) labelled by its heading. Put two or more in `.ui-columns` to place them side by side.                                                                                                                                                                                                                                                                                          |
| `Banner`                                 | A quiet full-bleed row: severity glyph and word, text, `actions`; optional live `role`.                                                                                                                                                                                                                                                                                                                                                                     |
| `State`                                  | The loading, empty or error line where content would be (`kind`, `children`, `action`); announced as `status` or `alert`.                                                                                                                                                                                                                                                                                                                                   |
| `Dialog`, `DialogClose`                  | Base UI modal: `title`, `description`, body, optional `actions` (a form ends in its own), `size` (`sm`/`md`/`lg`, or `xl` for a record over its list, full screen on a phone), controlled `open` or a `trigger`. The title row stays in view while it scrolls. Native `<dialog class="ui-dialog">` with the `ui-dialog-*` parts looks the same.                                                                                                             |
| `StatusGlyph`                            | 14px severity glyph plus its word; `label` may be rich content, `icon` swaps the glyph (running, queued), `hideLabel` keeps the word for screen readers only.                                                                                                                                                                                                                                                                                               |
| `Chip`                                   | 22px bordered chip: a tag (`children`) or a `label`/`value` metric, optional `severity` and `href`. No margin; group chips in `.ui-chips`.                                                                                                                                                                                                                                                                                                                  |
| `Button`                                 | Base UI button, 28px with a pressable edge; `variant` is `default`, `primary` or `danger`. For links use `ButtonLink`.                                                                                                                                                                                                                                                                                                                                      |
| `ButtonLink`                             | A real `<a href>` with the `ui-btn` look and the same `variant`s; `render={<Link to="…" />}` for router links. No `role="button"`.                                                                                                                                                                                                                                                                                                                          |
| `IconButton`                             | Icon-only button; `label` is required and becomes its accessible name.                                                                                                                                                                                                                                                                                                                                                                                      |
| `SearchField`                            | 28px search input on the field look with a leading icon and hidden label; `ref` reaches the input.                                                                                                                                                                                                                                                                                                                                                          |
| `Field`                                  | Label, control, hint and error wired with `id`, `aria-describedby` and `aria-invalid`; `stacked` or `inline`.                                                                                                                                                                                                                                                                                                                                               |
| `Meter`                                  | `role="meter"` 64px bar with its figure; values past `max` fill the bar.                                                                                                                                                                                                                                                                                                                                                                                    |
| `ThemeRow`                               | Sidebar row cycling system → light → dark.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `CommandPalette` and friends             | `createCommandPaletteStore` (binds ⌘K/Ctrl+K), `CommandPalette` (the modal), `CommandPaletteSearch` (combobox over grouped options; `breadcrumb`, `onBack`, `keepOpen` for steps), `CommandPaletteButton`, `isCommandPaletteShortcut`. The app supplies `sections` and `onSelect`, or uses `CommandPaletteCommands`. Items take `icon` (an `IconSlot`), `detail`, a second-line `description`, `hint` and `checked`; an IME's confirming Enter never picks. |
| `ICONS`, `THEME_ICON`                    | One lucide icon per meaning: refresh, copy, copied, close, menu, search, add, back, external, delete, expand, collapse and the three theme icons. Severity glyphs are `SEVERITY_ICON`.                                                                                                                                                                                                                                                                      |
| `createThemeStore`                       | Theme preference under the shared `ops-theme` key, reflected as `html[data-theme]`, with `theme-color` metas kept equal to the `bg` token. Works without a DOM (in memory).                                                                                                                                                                                                                                                                                 |
| `BREAKPOINTS`, `SIDEBAR_QUERY`           | The breakpoint numbers (`phone` 600, `sidebar` 900) and the media query scripts use.                                                                                                                                                                                                                                                                                                                                                                        |

### Overlays and inputs

Promoted from Tracker, generic: no data types, router or tRPC. Every popup
shares the menu look and is inert while it fades out (`leavingPopup`).
An `icon` is a lucide icon or an element an app draws (`IconSlot`: an
avatar, a swatch, a workflow-state glyph). `isComposing` tells an IME's
confirming Enter apart, Safari's early `compositionend` included.
An `icon` is a lucide icon or an element an app draws (`IconSlot`: an
avatar, a swatch, a workflow-state glyph). `isComposing` tells an IME's
confirming Enter apart, Safari's early `compositionend` included.

| Export                                                                                                                             | Renders                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Menu`, `MenuItem`, `MenuLinkItem`, `MenuCheckboxItem`, `MenuRadioGroup`, `MenuRadioItem`, `MenuGroup`, `MenuSeparator`, `Submenu` | A `trigger` button opening a Base UI menu. Items take `icon`, `checked` (the current value, as a check), `description`, `shortcut` (a keys string shown as a hint and as `aria-keyshortcuts`), `danger`, `disabled`, `keepOpen`; checkbox items stay open; `Submenu` opens on hover, ArrowRight or Enter.                                                                                                                                                                                                                                                                                                                                                                              |
| `ContextMenu`                                                                                                                      | The same items on a target (`children`, or `render` for e.g. a `<tr>`): right-click, long press, Shift+F10 or the Menu key, opened where the focused element is. With `targets` (a row selector) one menu serves a whole list and `onOpenChange` names the row and whether a long press opened it; the click of the finger lifting is never a choice. `isContextMenuKey` tells those keys apart.                                                                                                                                                                                                                                                                                       |
| `Popover`, `PopoverClose`                                                                                                          | An anchored panel (`title` or `label`, `size` `sm`/`md`/`lg`, `side`, `align`, `initialFocus`) with no arrow; Escape or a click outside closes it and focus returns to the trigger. `onOpenChange(open, details)` names the `reason` and can `cancel()` it, so Escape can step back inside.                                                                                                                                                                                                                                                                                                                                                                                            |
| `Select`                                                                                                                           | The 28px picker for a short list: `{ value, label, icon?, description?, disabled? }` options, or `{ label, options }` groups. `variant="icon"` shows only the icon (a row's property), `action` a fixed face that never keeps a value (a bulk bar), `fill` the column's width; `data` adds `data-*` attributes and the control carries `data-value`. Modal while open, as a native select is. A Base UI select in every browser (the native customizable `<select>` is Limited Availability and not used). `aria-describedby` and `invalid` (aria-invalid and the error border) pass through, and `onOpenChangeComplete` fires after the list has closed, the moment to move focus on. |
| `Combobox`                                                                                                                         | A searchable picker over the same options. Single: a 28px trigger and a list with its own search line. `multiple`: removable chips inside the control. `loadOptions(query, signal)` (debounced, aborted, "Searching…"), `onCreate` for a "Create “…”" row, groups and check marks.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ToastProvider`, `toast`                                                                                                           | One region per app. `toast.notify(title, { action?, description? })`, `toast.error(title)` (assertive, 10s), `toast.undo(title, { undo, expire? })` (6s), `toast.dismiss(id)`, `toast.undoLatest()` for ⌘Z. Glyph, word and text; at most four (`limit`); F6 focuses them. A fixed foot bar marked `data-toasts-above` lifts them clear.                                                                                                                                                                                                                                                                                                                                               |
| `Sheet`, `SheetClose`                                                                                                              | A modal panel on an edge (`side` `right`/`left`/`bottom`, `size` `md`/`lg`): title row, scrolling body, optional `actions`. Put navigation rows in `ul.ui-sheet-links` for a phone's "More".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `Avatar`, `ActorChip`, `initials`                                                                                                  | A 16/20/24px rounded-square picture with initials until it loads; `decorative` hides it beside the name. `ActorChip` is a tag chip with a 16px avatar, the name and a muted `kind`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `createShortcutRegistry`, `ShortcutSheet`, `KeyHint`, `formatShortcut`, `parseShortcut`, `ariaKeyshortcuts`                        | One list of shortcuts (`"c"`, `"g i"`, `"Mod+K"`) for the key handler and the help sheet; `scope`s, `anywhere`, editable targets and open dialogs ignored. `ownsKeys` and `isBlocked` replace the rules for which focused element or overlay keeps the keys. Register `?` to open `ShortcutSheet`. `KeyHint` draws keycaps.                                                                                                                                                                                                                                                                                                                                                            |
| `CommandPaletteCommands`, `createRecentCommands`, `matchesCommand`                                                                 | A ready `CommandPalette` body: filtered static `sections`, `loadSections(query, signal)` server results, nested `step`s with a breadcrumb (Backspace and Escape go back), `run(context)` after close, `stay`, and recent commands.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

A palette item with `href` (a record such as an issue) is a link: a plain
click or Enter chooses it, while ⌘ or Ctrl click, Shift click and the
middle button open it in a new tab or window.

Register shortcuts while a page is mounted from a ref callback that returns
its cleanup, so no effect is needed:

```tsx
const shortcuts = createShortcutRegistry({ groups: ["General", "Navigation"] });

function IssuesPage(): React.JSX.Element {
  const [help, setHelp] = useState(false);
  const bind = useCallback((element: HTMLElement | null) => {
    if (element === null) return;
    return shortcuts.register([
      {
        id: "help",
        keys: "?",
        description: "Keyboard shortcuts",
        group: "General",
        run: () => setHelp(true),
      },
      {
        id: "undo",
        keys: "Mod+Z",
        description: "Undo",
        group: "General",
        run: () => toast.undoLatest(),
      },
    ]);
  }, []);
  return (
    <main ref={bind}>
      <ShortcutSheet registry={shortcuts} open={help} onOpenChange={setHelp} />
    </main>
  );
}
```

Overlap with CU2: `components/keyboard/editable-target.ts` (`isEditableTarget`,
internal) and `KeyHint` duplicate CU2's `isEditableTarget` and `Kbd`;
whichever lands second folds them together.

Plain markup with classes: `ui-table` (with `ui-table-scroll`,
`ui-table-group`, `ui-table-child`, `ui-table-empty`, `tr[data-current]`,
`th[scope=row]`, `tfoot`, `caption`, `ui-num` for mono right-aligned figures,
`ui-fill` plus `ui-truncate` for a cell that takes the rest of the width,
`ui-row-link` for a whole-row link (in the row's first, lead cell), `ui-twist` for expand buttons,
`data-sticky` for a sticky head, and `data-stack` for label/value lines on a
phone using each cell's `data-label`), `ui-toolbar` and `ui-toolbar-end`,
`ui-section-body` (padded prose inside a section), `ui-columns`, `ui-chips`,
`ui-count`, `ui-zero`, `ui-mono`, `ui-muted`, `ui-strong`, `ui-truncate`,
`ui-skip-link` and `ui-sr-only`.

Severity is one of `ok`, `info`, `unknown`, `warning` or `error`. Set
`data-sev` on an element to expose `--ui-sev` (glyph and fill colour) and
`--ui-sev-ink` (text colour) to its descendants.

Hub's `/kit` page (open it from ⌘K) shows every piece in a list page and a
detail page, in both themes.

### Deprecated

These copy the old Hub look and are deleted with the page kit (K1), once Go
link and the Flags draft have moved off them. ESLint's `no-deprecated` flags
each use; Go link's are recorded in its `eslint-suppressions.json`.

| Deprecated                                                             | Use instead                                                 |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| `PageBody`                                                             | `<main id="main">` in `ConsoleShell`                        |
| `PageHeading`                                                          | `HeaderBar`                                                 |
| `SummaryGrid`, `.ui-summary*`                                          | `FigureStrip`                                               |
| `Card`, `CardToolbar`                                                  | `Section`, `.ui-toolbar`                                    |
| `Tag`                                                                  | `Chip`                                                      |
| `Segmented`                                                            | `Tabs`                                                      |
| `TopBar`, `ThemeToggle`                                                | `ConsoleShell`                                              |
| `SeverityBadge`                                                        | `StatusGlyph`                                               |
| `Button size="page"`                                                   | `Button` (28px)                                             |
| `.ui-data`, `.ui-eyebrow`, `.ui-input`, `.ui-select`, `.ui-block-head` | `.ui-table`, `HeaderBar`, `Field`, `SearchField`, `Section` |

Their components live in `src/components/page-kit/` and their styles in
`src/styles/page.css`, which also keeps the old banner,
state and 36px search look inside a `PageBody` so Go link renders unchanged.

## Detail pages, forms, time and feedback

| Export                                                                                           | Renders                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DescriptionList`                                                                                | A `<dl>` of `{ label, value, mono?, wide?, severity? }` items. `layout="grid"` auto-fits ~220px columns; `"rail"` is one column for a side rail.                      |
| `Disclosure`                                                                                     | Native `<details>` with a twisting chevron, `count`, `defaultOpen`.                                                                                                   |
| `CodeBlock`                                                                                      | Mono text in a focusable, labelled, scrolling region (`label` required); `lineNumbers`, `firstLine` (an excerpt of a longer file), `activeLine`, `wrap`.              |
| `CopyButton`                                                                                     | Copies `text`; icon-only or `variant="text"`; announces "Copied" or "Copy failed" in a polite live region and resets after 1.8s.                                      |
| `Pager`, `ListToggle`, `useCapped`                                                               | Keyset "Newest / Older" links (`renderLink`), and the "Show all N / Show fewer" toggle with the hook that caps a list (`cappedCount`).                                |
| `BackLink`                                                                                       | The arrow link for `HeaderBar`'s `lead`.                                                                                                                              |
| `Checkbox`, `RadioGroup`, `Switch`                                                               | Base UI controls with their labels and hints (`invalid`).                                                                                                             |
| `Fieldset`, `Textarea`, `InputAddon`                                                             | Legend and hint; multi-line input; input with a fixed `prefix` or `suffix` (`go/`). Spread `Field`'s control props onto the last two.                                 |
| `FormActions`, `ErrorSummary`                                                                    | Right-aligned submit row (`pending`, `pendingLabel`, `cancel`, `status`); focusable alert listing field errors as links.                                              |
| `fieldErrorMessage`, `collectErrorSummary`                                                       | The TanStack Form + Zod binding (below).                                                                                                                              |
| `RelativeTime`, `ExactTime`, `Duration`                                                          | `<time>` elements on one 30s ticker (`useNow`, paused while the tab is hidden).                                                                                       |
| `formatBytes`, `formatCount`, `formatPercent`, `formatDuration`, `formatRelative`, `formatExact` | The only way consoles format these. Temporal does the math, `Intl` the display.                                                                                       |
| `Kbd`, `useSearchShortcut`, `isEditableTarget`                                                   | Keycap; `/` focuses a search input unless typing or inside a dialog, menu or listbox.                                                                                 |
| `StatusDot`, `SavedStatus`, `Skeleton`, `EmailPreview`                                           | Live/connecting/reconnecting/offline dot and word; polite "Saved." line; bones (`line`, `block`, `rows`); sandboxed email frame with light/dark and plain-text views. |

**Forms** use TanStack Form with a Zod schema as `validators`. `Field` (with
an optional `id`) stays the field primitive; bind it like this:

```tsx
<form.Field name="slug">
  {(field) => (
    <Field label="Short link" error={fieldErrorMessage(field.state.meta)}>
      {(control) => (
        <InputAddon
          {...control}
          prefix="go/"
          name={field.name}
          value={field.state.value}
          onBlur={field.handleBlur}
          onChange={(event) => {
            field.handleChange(event.target.value);
          }}
        />
      )}
    </Field>
  )}
</form.Field>
```

Errors show once a field is touched (a failed submit touches all).
`collectErrorSummary(fieldMeta, { slug: { label, fieldId } })` feeds
`ErrorSummary`, with `fieldMeta` from
`form.Subscribe selector={(s) => s.fieldMeta}`.

**Conventions.** Timestamps are relative ("3m ago", "just now" under 45s)
with the exact time in the tooltip; absolute times are Pacific ("Nov 26,
14:02 PT"); bytes are binary (KiB, MiB, GiB); page titles read "Page · App".

## Data pieces

Tables, filters, activity feeds and small charts live in
`src/components/data/` with their styles in `src/styles/components/data/`.
`DataTable` runs on TanStack Table (`@tanstack/react-table` 9) and, past 200
rows, TanStack Virtual (`@tanstack/react-virtual` 3).

| Export                                | Renders                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DataTable<T>`                        | A `.ui-table` flush in its `Section`. `caption`/`hideCaption`, `rows`, `rowKey`, `rowLabel`, `columns` (`key`, `header`, `align`, `isRowHeader`, `fill`, `render`, `sortValue`, `exportValue`). Optional: `defaultSort`; `searchText` with `searchPlaceholder` and `initialSearch`; `filters` (drawn as `Tabs`, applied by the app) with `totalCount` and `countNoun`; `exportFilename`/`exportColumns` (Copy CSV and Copy JSON); `renderExpanded` with `initialExpandedKeys`; `initialCap` (25, "Showing N of M · Show all"); `emptyMessage`; `groupBy`; `selectable` with `selectedKeys`, `onSelectionChange` and `bulkActions`; `virtualize` (`true` against the page, `{ maxHeight }` in its own box); `sticky`; `stack`; `currentRowKey`/`onCurrentRowChange`; `keyboardNavigation` with `onRowOpen`. |
| `groupBySeverity`, `bucketBySeverity` | Heading rows per group, worst first (`SEVERITY_RANK`, `severityRank`, `parseSeverity`); each heading draws a twist, the `StatusGlyph`, its word and count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `FilterBar`                           | The `.ui-toolbar` row above a list: `search` (`SearchField`, optional `id`), a `filters` slot, the `count` ("12 of 143 alerts", a polite status; `more` reads a total that is only what has loaded as "100+ issues"), "Clear filters" while `active`, and `end` controls. `describeCount` and `filtersActive` are the pure helpers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `BulkBar`                             | While `count` is above zero: a region (`label`, "Bulk actions" by default) with "N selected", `actions` and "Clear selection", stuck to the bottom of the viewport. The actions wrap between the count and Clear selection (on their own line on a phone); toasts stack above the bar. Its live status is always mounted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Timeline`                            | An ordered event list (`items` of `{ id, when, whenText?, title, detail?, severity?, icon?, iconLabel?, actor?, meta? }`): mono time with the exact Pacific time on hover, a marker on a hairline rail, `groupByDay` under "Today"/"Yesterday" headings, `density="compact"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `useRowNavigation`                    | j and k move a current row through `keys`; Enter or `o` calls `onOpen`. Ignored while typing. Returns a ref for the list's element. `nextRowKey` is the pure step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Sparkline`                           | A 96×24 inline SVG line in the accent or a `severity` colour; decorative unless given a `label`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `StatusMatrix`                        | Targets against checks in a scrollable `.ui-table`: each cell a `StatusGlyph` with a short `label` and hover `detail`; a missing cell reads "Missing".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `Meter`, `StackedMeter`               | `Meter` gains `projected` (a tick), `detail`, `format` (readings read as "$86.40 of $150.00"), an inferred `severity` and `block` (full width with its label). `StackedMeter` splits one track into `segments` coloured by severity or the token series, with a legend.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`DataTable` searches with TanStack Table's global filter over one hidden
column, sorts numbers by value and text numerically and case-blind with
nulls last in both directions, and selects through TanStack's row
selection. View filters stay with the app, since only it knows what
"Firing" means. "Copy CSV" and "Copy JSON" copy the filtered, sorted rows
and announce the result; they are not `CopyButton`, which copies one value.
A table stuck to the page (`sticky`, or virtualized without `maxHeight`)
must fit the panel above phone width; on a phone it scrolls sideways and
its head scrolls with it.

## Tokens

`src/tokens.json` holds every token; `bun run generate` writes
`src/styles/tokens.css`, where each becomes `--ui-<name>`.

- `light` / `dark`: every colour as six-digit hex (the emails inline them).
- `translucent`: per-theme `backdrop` and the `shadow-menu` and
  `shadow-overlay` shadows.
- `scale`: spacing (`space-1` 4px … `space-8` 32px, `gutter` 20px),
  type (`text-xs` 11 … `text-figure` 21), weights (`weight-regular`,
  `-medium`, `-strong`), radii (`radius-xs` 2, `-sm` 5, `-md` 6, `-lg` 10,
  `-round` for dots only), sizes (`control` 28, `hit`, `nav-row`,
  `head-row`, `group-row`, `row`, `header`, `topbar`, `sidebar`), layers
  (`z-*`) and motion (`duration-*`, `ease-out`).
- `coarse`: overrides on touch screens (`hit` becomes 44px).
- `phone`: overrides at ≤ 600px (`gutter` becomes 16px).
- `breakpoints`: `phone` 600 and `sidebar` 900, also exported as
  `BREAKPOINTS`.
- `ROW_HEIGHTS` exports the `head-row`, `group-row` and `row` sizes in
  pixels, for a virtual list's size estimates (`DataTable`, Tracker's
  issue list).

`src/contrast.test.ts` enforces WCAG contrast for every colour pair the
components draw; the pairs are listed in the
[Console UI reference](https://wiki.sjer.red/reference/console-ui/).

## Consistency checks

1. **`src/vocabulary.test.ts`** reads every `src/styles/components/*.css`:
   no `text-transform`, letter-spacing only `0`/`normal`/the body value,
   font sizes, weights, radii and z-indexes only through tokens, the round
   radius only on dots, no `clamp()`, no colour literals, media queries in
   range syntax on the token breakpoints. The deprecated `page.css` has a
   frozen count per rule.
2. **The per-app scan** (`@shepherdjerred/console-ui/testing`). Each console
   has a `conformance.test.ts`:

   ```ts
   test("follows the console-ui vocabulary", async () => {
     expect(await conformanceProblems(import.meta.dirname)).toEqual([]);
   });
   ```

   It scans the directory's CSS, TS and TSX (tests, `e2e`, fixtures and
   generated code skipped) plus the package's `index.html`. Rules: colours
   only through `var(--ui-*)`; no redefined `--ui-*` token; no `font-family`
   outside `--ui-font-*`; no rule restyling a `.ui-*` class (its subject, or
   an unclassed element reached through one, as in `.ui-table tbody th`); no
   local copy of a shared piece (`.topbar`, `.nav-drawer`, `.panel`,
   `.badge`, `.eyebrow`, `.page-header`, `.segmented`, `.button`,
   `.skip-link`, `*-dialog*`, `*-banner`, `*-state`, `*-mobile-bar`,
   `*-kpi-card`, `*-picker`, …); no inline typography in TSX; no deprecated
   imports, `size="page"` or page-kit classes; `createThemeStore()` on the
   shared key; light and dark `theme-color` metas equal to `bg`; and the
   cascade layer rules below.

   **Cascade layers.** Unlayered app CSS beats every layered rule whatever
   its specificity, and a top-level app layer (`@layer tracker.elements`)
   outranks every `ui.*` layer, so a bare `a`, `button`, `time`, `h1` or
   `input` rule restyles the shared NavTabs and HeaderBar. Keep element
   defaults in the reserved `ui.app` layer, which `index.css` orders before
   the components (`@layer ui.reset, ui.tokens, ui.app, ui.components;`), so it
   works in any stylesheet load order: `@layer ui.app { a { … } }`. The scan flags unlayered rules whose subject
   is a bare element (`*`, `html`, `body` and a `:root` that sets more than
   custom properties included) and any `@layer` name other than `ui.app`
   (`ui.reset` and `ui.tokens` are also accepted). Allowed: anything inside a `ui.*` layer, class, id or
   attribute subjects, rules nested under a selector, and unlayered `:root`
   rules that only declare `--*` custom properties.

   `conformance-allowlist.json` beside the test lists today's violations as
   `{ rule, file, count, reason }` with **exact** counts. The test fails
   when a count rises (a new violation) or falls (lower the entry), so the
   list only shrinks. Start a new console's list with
   `bun packages/console-ui/scripts/conformance-baseline.ts <dir> "<reason>"`.

3. **`src/consumers.test.ts`**: every workspace that depends on console-ui
   has the scan, or an exemption with a reason (`ops-model` reads only
   `tokens.json`).
4. **`ConsoleShell`**: the frame is one component, so no console can drop
   the switcher, theme row, skip link or phone navigation.

## Rules for the stylesheet

- `index.css` declares `@layer ui.reset, ui.tokens, ui.app, ui.components` and
  imports one file per piece from `src/styles/components/`, then the
  deprecated `page.css`. An app's unlayered CSS always wins, which is why
  the scan forbids restyling shared classes.
- Apps put element defaults and app-only styles in `@layer ui.app { ... }`
  and nothing else in a layer. Unlayered element rules, or a top-level app
  layer declared after `ui.components`, would beat the shared components
  (a bare `button` or `svg` rule overrides `.ui-btn`); `ui.app` sits below
  `ui.components`, and because `index.css` fixes the order, this holds
  whatever order the stylesheets load in, with no app-side `layers.css`.
- Table cells are `nowrap` by default; add `data-wrap` to a `td` or `th`
  to let a headline or error text wrap.
- Every class starts with `ui-`; every colour, size, weight and radius is a
  `--ui-*` token. There is one focus ring (2px accent, 2px offset) and one
  backdrop.
- `reset.css` replaces Tailwind v4 Preflight. Its header lists the
  Preflight rules it drops.
- Inter comes from `@fontsource-variable/inter`. Berkeley Mono's Regular and
  Bold WOFF2 files live in `src/styles/fonts/`; `fonts.css` declares them with
  relative URLs, so every app's Vite build emits them as hashed `/assets/`
  files.

## Development

```bash
bunx turbo run generate build typecheck test lint --filter=@shepherdjerred/console-ui
```

`src/tokens.test.ts` fails when `tokens.css` is stale, a class lacks the
`ui-` prefix, a rule escapes its layer, or a colour literal appears in a
component stylesheet.

## Browser tests

Browser tests run in real Chromium through Vitest browser mode
(`@vitest/browser-playwright`, `vitest-browser-react`) and live in
`src/**/*.browser.test.tsx`. The unit `test` task excludes them.
`src/testing/browser.ts` provides the shared helpers: `expectNoAxeViolations`
(WCAG 2.2 AA tags, the set the Playwright suites use), `setTheme` for light and
dark, `setViewport` with `VIEWPORTS` (375 and 1280), and
`expectNoHorizontalOverflow`. A package opts in with a
`vitest.browser.config.ts` that default-exports
`browserTestConfig(packageJson.name)` from `src/testing/browser-config.ts` and
a `test:browser` script.

```bash
bunx playwright install chromium   # once per machine
bunx turbo run test:browser --filter=@shepherdjerred/console-ui
bun run e2e:affected               # every browser suite a branch affects, as CI selects them
```

The package is a target of the browser lane
(`ci/scripts/selection/playwright-targets.ts`, `task: "test:browser"`). Pull
requests do not run that lane; it runs on main pushes in the `ci-playwright`
image, which holds the matching Chromium, and collects the JUnit report. Run
`bun run e2e:affected` before marking a pull request ready. To add another
package, give it the config and script, add the Playwright and axe dev
dependencies, and list it as a target.
