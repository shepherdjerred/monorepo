import {
  ActivityIcon,
  AlertOctagonIcon,
  BarChart3Icon,
  BeakerIcon,
  BellRingIcon,
  BotIcon,
  ChartLineIcon,
  ClapperboardIcon,
  CpuIcon,
  FlagIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  HammerIcon,
  HardDriveIcon,
  HouseIcon,
  LayoutGridIcon,
  LinkIcon,
  ListTodoIcon,
  MailIcon,
  NotebookPenIcon,
  PackageIcon,
  PresentationIcon,
  RefreshCwIcon,
  RocketIcon,
  RssIcon,
  ShieldIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import {
  DEFAULT_PLATFORM_SURFACES,
  type PlatformIconKey,
  type PlatformSurfaces,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";

export type RailStatusTone = "ok" | "info" | "warning" | "error";

export type RailStatusEntry = {
  readonly tone: RailStatusTone;
  readonly count?: number;
  readonly label?: string;
};

export type RailStatusMap = Readonly<
  Record<string, RailStatusEntry | undefined>
>;

export const PLATFORM_ICONS: Readonly<Record<PlatformIconKey, LucideIcon>> = {
  activity: ActivityIcon,
  "alert-octagon": AlertOctagonIcon,
  "bar-chart-3": BarChart3Icon,
  beaker: BeakerIcon,
  "bell-ring": BellRingIcon,
  bot: BotIcon,
  "chart-line": ChartLineIcon,
  clapperboard: ClapperboardIcon,
  cpu: CpuIcon,
  flag: FlagIcon,
  "flask-conical": FlaskConicalIcon,
  "git-branch": GitBranchIcon,
  hammer: HammerIcon,
  "hard-drive": HardDriveIcon,
  house: HouseIcon,
  "layout-grid": LayoutGridIcon,
  link: LinkIcon,
  "list-todo": ListTodoIcon,
  mail: MailIcon,
  "notebook-pen": NotebookPenIcon,
  package: PackageIcon,
  presentation: PresentationIcon,
  "refresh-cw": RefreshCwIcon,
  rocket: RocketIcon,
  rss: RssIcon,
  shield: ShieldIcon,
  workflow: WorkflowIcon,
};

export function resolvePlatformIcon(key: PlatformIconKey): LucideIcon {
  return PLATFORM_ICONS[key];
}

function normaliseKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "");
}

const LABEL_ALIASES: Readonly<Record<string, string>> = {
  golink: "golink",
  golinks: "golink",
  cicache: "ci-cache",
  testengine: "test-engine",
  alertdashboard: "hub",
  opsdashboard: "hub",
};

/**
 * Infers the canonical `OperatorConsoleSurface.id` from an app's display label
 * when a console has not yet passed `currentAppId` explicitly.
 */
export function inferCurrentAppId(
  label: string,
  surfaces: PlatformSurfaces = DEFAULT_PLATFORM_SURFACES,
): string {
  const norm = normaliseKey(label);
  const aliased = LABEL_ALIASES[norm];
  if (aliased !== undefined) return aliased;
  const matched = surfaces.operatorConsoles.find(
    (entry) =>
      normaliseKey(entry.id) === norm || normaliseKey(entry.label) === norm,
  );
  if (matched !== undefined) return matched.id;
  const personal = surfaces.personalApps.find(
    (entry) =>
      normaliseKey(entry.id) === norm || normaliseKey(entry.label) === norm,
  );
  return personal?.id ?? norm;
}

/** Extracts display hostname from a surface URL (e.g. `hub.tailnet-1a49.ts.net`). */
export function hostDisplayName(host: string): string {
  try {
    return new URL(host).hostname;
  } catch {
    return host;
  }
}
