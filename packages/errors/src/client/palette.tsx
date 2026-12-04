import {
  CommandPalette,
  CommandPaletteCommands,
  createCommandPaletteStore,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { useRouter } from "@tanstack/react-router";
import type { ProjectSummary } from "#shared/contract.ts";
import { splitHref } from "./links.tsx";
import {
  buildStaticSections,
  loadIssueSections,
  type PaletteContext,
} from "./palette-model.ts";
import {
  themeStore as defaultThemeStore,
  useThemePreference,
} from "./theme.ts";
import { useTRPCClient } from "./trpc.ts";

export const PALETTE_LABEL = "Search and commands";

/** Whether the palette is open; creating it binds ⌘K and Ctrl+K. */
export const paletteStore = createCommandPaletteStore();

/** Issue matches load once at least this many characters are typed. */
const MIN_ISSUE_QUERY = 2;

export function ErrorsPalette({
  projects,
  store = defaultThemeStore,
}: {
  readonly projects: readonly ProjectSummary[];
  readonly store?: ThemeStore | undefined;
}): React.JSX.Element {
  const router = useRouter();
  const client = useTRPCClient();
  const preference = useThemePreference(store);
  const context: PaletteContext = {
    navigate: (to) => {
      void router.navigate(splitHref(to));
    },
    theme: store,
  };
  return (
    <CommandPalette store={paletteStore} label={PALETTE_LABEL}>
      <CommandPaletteCommands
        store={paletteStore}
        label={PALETTE_LABEL}
        placeholder="Jump to project, search issues, or run a command…"
        context={context}
        sections={buildStaticSections(projects, preference, store)}
        minQueryLength={MIN_ISSUE_QUERY}
        searchingText="Searching issues…"
        errorText="Issue search unavailable."
        loadSections={(query, signal) =>
          loadIssueSections(
            (input, abort) =>
              client.issues.list.query(input, { signal: abort }),
            query,
            signal,
          )
        }
      />
    </CommandPalette>
  );
}
