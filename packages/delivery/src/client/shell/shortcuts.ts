import {
  createShortcutRegistry,
  type PaletteCommand,
  type PaletteSections,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import { WorkflowIcon, type LucideIcon } from "lucide-react";

const FILTER_SEARCH_SELECTOR = "#delivery-filter-search";

export const deliveryShortcuts = createShortcutRegistry({
  groups: ["Navigation", "General"],
});

type DeliveryNavGroup = {
  readonly label: string;
  readonly items: readonly {
    readonly to: string;
    readonly label: string;
    readonly icon: LucideIcon;
  }[];
};

type PaletteServiceEntry = {
  readonly id: string;
  readonly title: string;
  readonly environments: readonly {
    readonly id: string;
    readonly name: string;
  }[];
};

function focusFilterSearch(
  root: ParentNode | undefined = typeof document === "undefined"
    ? undefined
    : document,
): boolean {
  if (root === undefined) return false;
  const element = root.querySelector<HTMLElement>(FILTER_SEARCH_SELECTOR);
  if (element === null) return false;
  element.focus();
  if (element instanceof HTMLInputElement) element.select();
  return true;
}

export function registerDeliveryShortcuts(
  registry: ShortcutRegistry,
  handlers: {
    readonly navigate: (href: string) => void;
    readonly openShortcuts: () => void;
    readonly focusFilter?: () => boolean;
  },
): () => void {
  const focusFilter = handlers.focusFilter ?? (() => focusFilterSearch());
  return registry.register([
    {
      id: "nav-overview",
      keys: "g o",
      description: "Go to Overview",
      group: "Navigation",
      run: () => {
        handlers.navigate("/");
      },
    },
    {
      id: "nav-pipelines",
      keys: "g p",
      description: "Go to Pipelines",
      group: "Navigation",
      run: () => {
        handlers.navigate("/pipelines");
      },
    },
    {
      id: "nav-deployments",
      keys: "g d",
      description: "Go to Deployments",
      group: "Navigation",
      run: () => {
        handlers.navigate("/deployments");
      },
    },
    {
      id: "nav-approvals",
      keys: "g a",
      description: "Go to Approvals",
      group: "Navigation",
      run: () => {
        handlers.navigate("/approvals");
      },
    },
    {
      id: "focus-filter",
      keys: "/",
      description: "Focus filter search",
      group: "General",
      run: () => focusFilter(),
    },
    {
      id: "command-palette",
      keys: "Mod+K",
      description: "Open command palette",
      group: "General",
    },
    {
      id: "help",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "General",
      run: () => {
        handlers.openShortcuts();
      },
    },
  ]);
}

/**
 * Local `⌘K` sections for Delivery: navigation pages plus any loaded
 * pipelines/services from the grid or hub query cache.
 */
export function buildDeliveryPaletteSections(
  navGroups: readonly DeliveryNavGroup[],
  services: readonly PaletteServiceEntry[],
  onNavigate: (href: string) => void,
): PaletteSections<undefined> {
  const navSections: PaletteSections<undefined> = navGroups.map((group) => ({
    heading: group.label,
    items: group.items.map((item) => ({
      id: `delivery:${item.to}`,
      label: item.label,
      detail: item.to,
      icon: item.icon,
      href: item.to,
      run: () => {
        onNavigate(item.to);
      },
    })),
  }));

  if (services.length === 0) return navSections;

  const serviceItems: PaletteCommand<undefined>[] = services.map((service) => {
    const href = `/pipelines/${encodeURIComponent(service.id)}`;
    const envNames = service.environments.map((env) => env.name).join(" ");
    return {
      id: `delivery:service:${service.id}`,
      label: service.title,
      detail: service.id,
      keywords: `${service.id} ${service.title} ${envNames} pipeline service`,
      icon: WorkflowIcon,
      href,
      run: () => {
        onNavigate(href);
      },
    };
  });

  return [
    ...navSections,
    { heading: "Pipelines & services", items: serviceItems },
  ];
}
