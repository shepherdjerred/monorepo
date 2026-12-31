# Scout web app

The Scout SPA, served at `/app/` on scout-for-lol.com. Members review players
and matches or ask questions in Explore. Server managers configure tracked
players, reports, subscriptions, competitions, and Dares. Data comes from `@scout-for-lol/backend` over tRPC; UI comes
from `@scout-for-lol/design-system`.

Run it against a local backend with the Scout dev harness rather than this
package's `dev` script directly:

```bash
bun run --filter='./packages/scout-for-lol' dev:web    # backend :3000, SPA :5180
bun run --filter='./packages/scout-for-lol' dev:login  # prints a signed session URL
```

The Storybook browser tests serve the built catalog with the repository's
mise-managed Node runtime, selecting only Node so the browser image does not
install unrelated toolchains. Resolving it through mise keeps Vite's HTTP server
on Node when Playwright runs under Bun; the Bun server can abort concurrent
browser requests with `ERR_STREAM_WRITE_AFTER_END`.

## Menu

`src/lib/routes/app-navigation.ts` owns the menu's groups (You, League,
Servers) and the account menu's entries. Features of one server (managing it,
Hall of Fame, Duels, Dares) are linked from that server's page, never from the
menu; `src/lib/server/my-servers.ts` decides which links a server gets.

## Privacy settings

The account menu's **Settings** entry opens `/app/settings`. A Discord
login can verify multiple League accounts with Riot and choose each account's
game-start and game-end notifications globally. No server membership or manager
permission is needed.
The page, headed **Your accounts**, lists the linked accounts and the Discord
sign-in, then gives each account its own match-notification toggle with a brief
confirmation after saving.
Existing toggles work even when new linking is disabled or unconfigured.
An account already owned by another Discord login links to support instead of
transferring ownership. Settings stories cover enabled, disabled, empty,
unconfigured, multiple-account, and conflict states.

## Player and match review

Player profiles keep their tab, game window, queues, champion filter, and
history cursors in the URL. Match links carry that state back to the profile;
route presentation restores scroll on browser Back.

Consumer and Explore matches share the match review components, with separate
authorization through `consumerMatch.reviewTimeline` and
`exploreMatch.reviewTimeline`. Each endpoint reads compact snapshots and all
key events from the existing report lake. Scrubbing and event filters run
locally. Positions and comparisons use the last recorded snapshot at or before
the selected time; the UI labels that time and never interpolates movement.
Advanced event and frame tables load only when expanded. Consumer identity
and access checks remain separate from Explore's neutral match presentation.

## Explore inspection and inline references

Each tool step exposes its recorded input and output, including the skill name
and exact loaded instructions. Large payloads load on demand, with copy and
JSON download controls. Legacy turns label missing recordings explicitly.
Shared transcripts expose public evidence and keep confirmation actions gated
to the owner; every lazy read rechecks the current share token and branch.

Controlled `scout://` Markdown references render bundled champion, ability,
item, rune and summoner spell icons. Descriptions and their data version are
frozen with the answer; icons use the current bundled asset catalog. Hover,
keyboard focus and tap open descriptions. Unknown references stay plain text,
and arbitrary Markdown images remain disabled. Player links use real profiles
resolved by the backend in the asker's authorized servers.

## Storybook

Components render in isolation in Storybook, with no backend and no Discord
login:

```bash
bun run storybook        # http://localhost:6007
bun run build:storybook  # static catalog in storybook-static/
```

`bun run build` is unrelated — it builds the deployed SPA into `dist/`.

`bun run test:e2e` checks every catalog story with three workers in CI.
The static preview resolves the installed Node pin with `mise where node` from
the repository root, validates the runtime, and launches its absolute executable
path. This bypasses
Bun's `node` shim without installing unrelated toolchains in browser CI.

`.storybook/vite.config.ts` is deliberately separate from the SPA's
`vite.config.ts`, which carries three things a catalog must not inherit:
`base: "/app/"`, a dev proxy to a backend no story talks to, and port 5180.

### What wraps a story

`.storybook/preview.tsx` installs the same context `main.tsx` does, outermost
first: `ScoutThemeProvider surface="app"`, then `QueryClientProvider` +
`TRPCProvider` + `LoadingBlockDefaults`, then `MemoryRouter`. Stories never
wrap themselves in any of those.

The Skin and Mode toolbar globals seed the real `scout-theme-v1` preference and
remount the provider, so a story boots the way a page load does. Stories import
`src/styles/global.css`, not the design-system stylesheet on its own — the
`@theme inline` block there is what maps `--scout-*` tokens onto the Tailwind
utilities these components are written in.

### Data

There is no request mocking in this repo, so `src/lib/storybook/trpc-stub.ts`
gives Storybook a tRPC transport that never settles. An unseeded query stays
pending, which renders the component's loading state deterministically instead
of a network error no user would see.

A story that wants real data declares it:

```tsx
export const Leaderboard: Story = {
  parameters: {
    seedQueries: [
      (trpc, queryClient) => {
        queryClient.setQueryData(
          trpc.competition.leaderboard.queryOptions({ competitionId }).queryKey,
          leaderboardFixture,
        );
      },
    ],
  },
};
```

The key must come from `trpc.<path>.queryOptions(<the exact input the component
passes>).queryKey`. A hand-written key, or a different input, produces a
different key: the seed misses silently and the story spins forever.

Two more parameters: `routerEntries` sets the MemoryRouter's initial path, and
`router: "none"` opts out of the router entirely — needed only by
`chrome/route-error-panel`, which builds its own `createMemoryRouter` because
nesting routers throws.

### Adding a story

Story files are **grouped**: one `*.stories.tsx` per component family,
colocated with those components (`src/components/dares/`
covers seven card components). Grouping is not cosmetic — `.stories.tsx` counts
against the 25-file-per-directory source budget, and one file per component
would break `dares`, `competition`, and `explore`.

Use CSF3 with `satisfies` rather than a type assertion, kebab-case filenames,
and explicit `.tsx` extensions on relative imports. Files under
`src/components/**` may import `#src/lib/*` and `#src/hooks/*` but never
`#src/routes/*` — `check-architecture` enforces that in `bun run lint`.

## Tests

```bash
bun run test      # vitest over src
bun run test:e2e  # Playwright over the built catalog
```

`test:e2e` depends on `build:storybook` and serves `storybook-static/` through
`vite preview` on port 5191. It walks every story in the built index and
asserts it mounts, logs no page error, and reports no axe violations. It runs
one theme: the design-system suite already sweeps both skins and both modes
over the primitives these screens are built from, so what is left to check here
is composition and data state, neither of which varies by theme.
