import {
  CommandPalette,
  CommandPaletteCommands,
  createCommandPaletteStore,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { useNavigate } from "react-router";
import type { ProjectSummary } from "#shared/contract.ts";
import { fetchIssues } from "./api.ts";
import {
  buildStaticSections,
  issueToPaletteCommand,
  type PaletteContext,
} from "./palette-model.ts";
import {
  themeStore as defaultThemeStore,
  useThemePreference,
} from "./theme.ts";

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
  const navigate = useNavigate();
  const preference = useThemePreference(store);
  const context: PaletteContext = {
    navigate: (to) => {
      void navigate(to);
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
        loadSections={async (query, signal) => {
          const result = await fetchIssues(
            { q: query.trim(), tab: "all", limit: 8 },
            signal,
          );
          return result.items.length === 0
            ? []
            : [
                {
                  heading: "Matching issues",
                  items: result.items.map((issue) =>
                    issueToPaletteCommand(issue),
                  ),
                },
              ];
        }}
      />
    </CommandPalette>
  );
}
