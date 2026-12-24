import {
  ConsoleCommandPalette,
  createCommandPaletteStore,
  type PaletteCommand,
  type PaletteSections,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { hubFederatedSearch } from "@shepherdjerred/console-client";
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

const CLOSED_SNAPSHOT = (): boolean => false;

/** The ⌘K palette; composes Flags deployments/flags with cross-console search. */
export function FlagsPalette({
  theme,
}: {
  readonly theme: ThemeStore;
}): React.JSX.Element {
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
      });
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
      theme={theme}
      localSections={localSections}
      fetchSearch={hubFederatedSearch}
      onNavigate={onNavigate}
      label={PALETTE_LABEL}
      placeholder="Search deployments, flags, or switch consoles…"
    />
  );
}
