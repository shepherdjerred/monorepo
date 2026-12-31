# Scout design system

Shared React components, design tokens, brand assets, and Satori render
helpers behind every Scout surface: the marketing site, the docs site, the
management app, the desktop client, and the report renderer.

Consumers import source through the `exports` map in `package.json`, never a
build output. `bun run build` produces the Storybook catalog, not a library
bundle:

```ts
import { Button } from "@scout-for-lol/design-system/components/button";
import { scoutColors } from "@scout-for-lol/design-system/satori/colors";
import "@scout-for-lol/design-system/styles.css";
```

## Storybook

Storybook is the component catalog.

```bash
bun run dev    # http://localhost:6006
bun run build  # static catalog in storybook-static/
```

The built catalog deploys to its own bucket, with the management app's
components composed under `/app/`. `packages/scout-for-lol` assembles both
into one site with `bun run build:storybook-site`, and the Woodpecker `sites`
lane deploys it from main. The hostname isn't documented here yet — it isn't
live until the DNS, OpenTofu, and ArgoCD changes that create it land and
reconcile; add it once it answers 200.

The toolbar carries two Scout globals, **Skin** (`modern` / `classic`) and
**Mode** (`light` / `dark` / `system`). They are applied by the decorator in
`.storybook/preview.tsx`, which wraps every story in `ScoutThemeProvider` and
pushes the selection through the same `scout-theme-v1` localStorage
preference and `data-scout-skin` / `data-scout-mode` attributes that ship to
users. The globals seed a story on mount and on change only — a story that
changes the theme from inside, such as `Runtime/ThemeMenu`, keeps that change.
`.storybook/main.ts` injects the pre-paint theme bootstrap script so stories
resolve their theme before first paint, exactly as a real Scout page does.

Champion art, rank crests, fonts, and brand marks are served under
`/assets/scout/**` by `scoutAssetsPlugin` (`src/build/index.ts`), which
Storybook picks up from `vite.config.ts` and which copies those assets into
`storybook-static/` on build.

### Adding a story

Stories are colocated with their component and named in kebab-case
(`src/components/button.stories.tsx`). Use CSF3 with `satisfies` rather than a
type assertion, and give relative imports an explicit extension:

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Badge } from "./badge.tsx";

const meta = {
  title: "Components/Badge",
  component: Badge,
  tags: ["autodocs"],
} satisfies Meta<typeof Badge>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { children: "Ranked Solo/Duo" } };
```

Do not add `.mdx` files; autodocs covers documentation.

## Tests

```bash
bun run test      # vitest over src (tokens, theme runtime, asset plugin)
bun run test:e2e  # Playwright over the built catalog
```

`test:e2e` depends on `build`, and Playwright serves `storybook-static/`
through `vite preview`. Run
`bunx turbo run build --filter=@scout-for-lol/design-system` first when
invoking Playwright directly, otherwise the spec has no story index to read.

Playwright runs on Bun. The preview launcher resolves the installed Node pin
with `mise where node` from the repository root and runs Vite using that absolute
executable. Only the root toolchain config needs to be trusted. This keeps
Bun's temporary `node` shim out of Vite's HTTP server runtime. Run `mise install`
before previewing locally; the CI browser lane installs the same Node pin.
The Turbo E2E task passes through `MISE_DATA_DIR` so the launcher finds that
installation when CI stores its runtimes outside mise's default directory.

`e2e/catalog.spec.ts` walks every story in `storybook-static/index.json` and
asserts it mounts, logs no page error, loads every image, and reports no axe
violations, in two theme combinations (`modern`/`dark` and `classic`/`light`).
Cost is linear in story count — 434 cases in about four minutes — and the
`themes` array in that spec is the knob if the suite ever needs to shrink.
Page-structure axe rules are disabled there because a story renders a
component, not a document. The image assertion is load-bearing: a broken asset
URL still renders an element with alt text, so nothing else would catch it.

`e2e/theme-runtime.spec.ts` and `e2e/forms.spec.ts` cover behavior that a
render check cannot: cross-tab theme synchronization, system-appearance
tracking with pre-paint attributes, keyboard operation and dialog focus
restoration, and native form validation semantics. They target specific
stories by id, so renaming those stories or their exports breaks the specs —
`Runtime/ThemeMenu` → `Default`, `Components/Overlays/Dialog` → `CreateReport`,
and `Components/Forms/Field` → `SemanticFormStates` are load-bearing names.
`e2e/rich-tooltip.spec.ts` drives `Domain/EntityTooltip` → `Interactive`,
`ThreeLayers` and `Delegated` the same way.

The parts both Scout catalogs share — the story-index loader, the page-level
axe exclusions, the mount assertions, and the CI reporter shape — live in
`src/storybook/e2e.ts`, and the toolbar globals and theme seeding in
`src/storybook/preview.ts`. They are exported as
`@scout-for-lol/design-system/storybook/e2e` and `.../storybook/preview` so the
app's catalog consumes them rather than copying them.
Both catalogs also use `.../storybook/preview-runtime` to launch their static
preview with the installed Node runtime.

Cross-browser visual coverage lives in `@scout-for-lol/design-audit`, which
exercises the shipped Scout surfaces nightly. This package runs chromium only.

## Star chart art

`@scout-for-lol/design-system/art` draws Scout's own art from data: rings and
star trails are people and progress, tick marks are time left, contour lines are
exploring or an empty result, and the compass star is Scout itself, a record or
a win. `Art/ContactSheet` shows every piece.

- The highlight colour marks you, and nobody else. Pass `you` only for the
  signed-in reader. Scout's star, and the one line of land it found, share it.
- Pieces take values, never paths, and the same data always draws the same
  picture, so they render on a server with no script.
- A piece is hidden from assistive technology until it gets a `label`. Give one
  whenever the words beside it don't already say what it shows.
- Scenes go behind words with `ArtStage`, or with `ArtBackdrop` inside a panel
  that lays out its own words. `--scout-art-words` is how wide those words are.

## Rich tooltips

`RichTooltip` (`components/overlays/rich-tooltip`) is a layered shell: hover
opens a layer after 350 ms, focus opens it at once, a layer stays open while
the pointer or focus is in it or in a layer it opened (150 ms grace), and a
`RichTooltip` inside another's `content` opens beside its parent. Escape closes
the top layer only. Under 640 px a tap opens a bottom sheet instead, and a
tapped part replaces the sheet's content behind a back control. The sheet is
also keyboard-operable: Enter or Space on a trigger opens it (a page-rendered
element with a `tabindex` gets no click from those keys, so the sheet handles
them), focus moves into it, and Escape closes it and returns focus to the
trigger. A page-rendered link stays a popover on a phone, so focus shows its
layer and Enter follows the link. The timing
rules live in `hover-layer-controller.ts` and are tested with fake timers. The
shell never fetches.

`domain/tooltips/entity-tooltip` supplies the bodies for champions, abilities, items,
runes, summoner spells and keywords from the `GameFact` shape, and
`domain/tooltips/player-tooltip` the player body. Each takes a `scout` node and an
`href`; the page owns Scout's numbers. `GameFactTooltip` wires a trigger to a
body through `useGameFact`, which loads through the `GameFactProvider`'s
`loader` (the app passes `loadGameFact` from
`@scout-for-lol/data/game-facts/client.ts`), caches in memory and aborts the
request when the layer closes. The facts' types come from
`@scout-for-lol/data/game-facts/schema.ts`, and the stories load the generated
fact JSON itself (`entity-tooltip.facts.ts`), never retyped values.

A server-rendered page that has no React tree around its icons marks each one
with `data-game-fact="<kind>/<key>"` and `data-game-fact-name` (the
`gameFactAttributes` helper in `@scout-for-lol/data/game-facts/trigger.ts`) and
mounts one `DelegatedGameFactTooltips` island inside a `GameFactProvider`. The
island listens on the document for the pointer or focus reaching a marked
element and gives it a `RichTooltip` through `triggerElement`, so the page pays
for one island, not one per icon. It renders no Scout block. The public
champion and matchup pages use it; `Domain/EntityTooltip` → `Delegated` is its
story.

## Tokens

`tokens/themes.json` is the source of truth. `bun run generate` writes
`src/generated/tokens.ts` and `styles/generated/tokens.css`; `bun run
check:generated` fails when either drifts. Never edit the generated files.

The token generator reads local theme files and uses the workspace formatter.
It overrides the shared Prisma setup dependency so an unrelated lockfile
edit can reuse the generated tokens and the public site build. Changes to
the theme, schema, generator or its dependencies still invalidate that work.
