import {
  ConsoleCommandPalette,
  createCommandPaletteStore,
  type CommandPaletteItem,
  type CommandPaletteSection,
  type PaletteCommand,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import { hubFederatedSearch } from "@shepherdjerred/console-client";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { PLATFORM_SURFACES } from "@shepherdjerred/ops-model/tool-links.ts";
import { FlagIcon } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useNavigateHref } from "./router.tsx";
import { useDeployments } from "./api.ts";
import { deploymentIcon, VIEWS } from "./nav.ts";
import { deploymentPath, flagPath, splitDeploymentId } from "./model.ts";
import { useDocuments } from "./views/views-api.ts";

export const PALETTE_LABEL = "Search deployments and flags";

/** Whether the palette is open; creating it binds ⌘K and Ctrl+K. */
export const paletteStore = createCommandPaletteStore();

export type PaletteItem = CommandPaletteItem & { readonly href: string };

/** At most this many flag matches; a broad query should be narrowed. */
const FLAG_LIMIT = 50;

function matches(text: string, needle: string): boolean {
  return needle.length === 0 || text.toLowerCase().includes(needle);
}

/**
 * The palette's results for `query`: views and deployments always, flags
 * across every loaded deployment once something is typed.
 */
export function paletteSections(
  query: string,
  ids: readonly string[],
  documents: readonly {
    readonly id: string;
    readonly flags: readonly FlagValue[];
  }[],
): CommandPaletteSection<PaletteItem>[] {
  const needle = query.trim().toLowerCase();
  const views = VIEWS.filter((view) => matches(view.label, needle)).map(
    (view): PaletteItem => ({
      id: `view:${view.href}`,
      label: view.label,
      icon: view.icon,
      href: view.href,
    }),
  );
  const deployments = ids
    .filter((id) => matches(id, needle))
    .map((id): PaletteItem => {
      const { catalog, stage } = splitDeploymentId(id);
      return {
        id: `deployment:${id}`,
        label: id,
        icon: deploymentIcon(stage),
        href: deploymentPath(catalog, stage),
      };
    });
  const flags =
    needle.length === 0
      ? []
      : documents
          .flatMap((document) => {
            const { catalog, stage } = splitDeploymentId(document.id);
            return document.flags
              .filter((flag) => matches(flag.key, needle))
              .map((flag): PaletteItem => ({
                id: `flag:${document.id}:${flag.key}`,
                label: flag.key,
                detail: document.id,
                icon: FlagIcon,
                href: flagPath(catalog, stage, flag.key),
              }));
          })
          .slice(0, FLAG_LIMIT);
  return [
    { heading: "Views", items: views },
    { heading: "Deployments", items: deployments },
    { heading: "Flags", items: flags },
  ].filter((section) => section.items.length > 0);
}

const CLOSED_SNAPSHOT = (): boolean => false;

/** The ⌘K palette; composes Flags deployments/flags with cross-console search. */
export function FlagsPalette(): React.JSX.Element {
  const navigate = useNavigateHref();
  const open = useSyncExternalStore(
    paletteStore.subscribe,
    paletteStore.isOpen,
    CLOSED_SNAPSHOT,
  );
  const deployments = useDeployments();
  const ids = useMemo(
    () => deployments.data?.map((deployment) => deployment.id) ?? [],
    [deployments.data],
  );
  const documents = useDocuments(open ? ids : []);

  const onNavigate = useCallback(
    (href: string): void => {
      if (href.startsWith("/")) {
        navigate(href);
      } else if ("location" in globalThis) {
        globalThis.location.assign(href);
      }
    },
    [navigate],
  );

  const localSections = useMemo<PaletteSections<undefined>>(() => {
    const viewItems: PaletteCommand<undefined>[] = VIEWS.map((view) => ({
      id: `view:${view.href}`,
      label: view.label,
      icon: view.icon,
      href: view.href,
      run: () => {
        onNavigate(view.href);
      },
    }));
    const deploymentItems: PaletteCommand<undefined>[] = ids.map((id) => {
      const { catalog, stage } = splitDeploymentId(id);
      const href = deploymentPath(catalog, stage);
      return {
        id: `deployment:${id}`,
        label: id,
        icon: deploymentIcon(stage),
        href,
        run: () => {
          onNavigate(href);
        },
      };
    });
    const flagItems: PaletteCommand<undefined>[] = documents
      .flatMap((result) => (result.data === undefined ? [] : [result.data]))
      .flatMap((document) => {
        const { catalog, stage } = splitDeploymentId(document.id);
        return document.flags.map((flag): PaletteCommand<undefined> => {
          const href = flagPath(catalog, stage, flag.key);
          return {
            id: `flag:${document.id}:${flag.key}`,
            label: flag.key,
            detail: document.id,
            keywords: `flag ${flag.key} ${document.id}`,
            icon: FlagIcon,
            href,
            run: () => {
              onNavigate(href);
            },
          };
        });
      })
      .slice(0, FLAG_LIMIT);
    return [
      { heading: "Views", items: viewItems },
      ...(deploymentItems.length === 0
        ? []
        : [{ heading: "Deployments", items: deploymentItems }]),
      ...(flagItems.length === 0
        ? []
        : [{ heading: "Flags", items: flagItems }]),
    ];
  }, [documents, ids, onNavigate]);

  return (
    <ConsoleCommandPalette
      store={paletteStore}
      currentAppId="flags"
      surfaces={PLATFORM_SURFACES}
      localSections={localSections}
      fetchSearch={hubFederatedSearch}
      onNavigate={onNavigate}
      label={PALETTE_LABEL}
      placeholder="Search deployments, flags, or switch consoles…"
    />
  );
}
