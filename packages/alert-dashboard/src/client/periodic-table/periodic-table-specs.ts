import { TOOL_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

export type PeriodicCategory = "console" | "product" | "storm" | "platform";

export type PeriodicPlacement =
  | {
      readonly kind: "main";
      readonly col: number;
      readonly row: number;
    }
  | {
      readonly kind: "detached";
      readonly detachedRow: 1 | 2;
      readonly col: number;
    };

export type PeriodicElementSpec = {
  readonly atomicNumber: number;
  readonly symbol: string;
  readonly shortName: string;
  readonly category: PeriodicCategory;
  readonly placement: PeriodicPlacement;
  readonly toolkitCommand: string;
  readonly externalUrl?: string;
};

type MainRow = readonly [
  id: string,
  n: number,
  sym: string,
  name: string,
  cat: PeriodicCategory,
  col: number,
  row: number,
  cmd?: string | undefined,
  url?: string | undefined,
];

type DetachedRow = readonly [
  id: string,
  n: number,
  sym: string,
  name: string,
  row: 1 | 2,
  col: number,
];

const MAIN_ROWS: readonly MainRow[] = [
  // Operator Consoles (15) — Cols 1–4 (stepped s-block tower: 1 + 2 + 4 + 4 + 4)
  ["ops-dashboard", 1, "H", "Hub", "console", 1, 1, "toolkit hub status"],
  [
    "tracker",
    2,
    "Tr",
    "Tracker",
    "console",
    1,
    2,
    "toolkit tracker list --limit 10",
  ],
  ["delivery", 3, "Dl", "Delivery", "console", 2, 2, "toolkit delivery status"],
  [
    "errors",
    4,
    "Er",
    "Errors",
    "console",
    1,
    3,
    "toolkit errors list --limit 10",
  ],
  ["flags", 5, "Fl", "Flags", "console", 2, 3, "toolkit flags list"],
  [
    "analytics",
    6,
    "An",
    "Analytics",
    "console",
    3,
    3,
    "toolkit analytics live --limit 20",
  ],
  [
    "artifacts",
    7,
    "Ar",
    "Artifacts",
    "console",
    4,
    3,
    "toolkit artifacts list",
  ],
  ["test-engine", 8, "Te", "Test Engine", "console", 1, 4],
  ["agents", 9, "Ag", "Agents", "console", 2, 4, "toolkit agents list"],
  [
    "experiments",
    10,
    "Ex",
    "Experiments",
    "console",
    3,
    4,
    "toolkit experiments list --due",
  ],
  ["outbound-mail", 11, "Ml", "Mail", "console", 4, 4],
  ["feeds", 12, "Fd", "Feeds", "console", 1, 5],
  ["golink", 13, "Go", "Go Links", "console", 2, 5],
  ["charts", 14, "Ch", "Charts", "console", 3, 5],
  ["ci-cache", 15, "Cc", "CI Cache", "console", 4, 5, "toolkit ci load"],

  // Personal & Product Apps (18) — Center block Cols 5–10, Rows 3–5
  ["media", 16, "Md", "Media", "product", 5, 3],
  ["tasknotes-server", 17, "Tn", "TaskNotes", "product", 6, 3],
  ["scout-for-lol", 18, "Sc", "Scout", "product", 7, 3],
  ["arcade", 19, "Ac", "Arcade", "product", 8, 3],
  ["starlight-karma-bot", 20, "Sk", "Karma Bot", "product", 9, 3],
  ["llm-gateway", 21, "Lm", "LLM Gateway", "product", 10, 3],
  ["static-sites", 22, "St", "Static Sites", "product", 5, 4],
  ["glitter-boys-launcher", 23, "Gb", "GB Launcher", "product", 6, 4],
  [
    "home",
    24,
    "Ha",
    "Home Asst",
    "product",
    7,
    4,
    undefined,
    TOOL_HOSTS.homeassistant,
  ],
  ["self-hosted-apps", 25, "Sh", "Self-Hosted", "product", 8, 4],
  [
    "temporal",
    26,
    "Tm",
    "Temporal",
    "product",
    9,
    4,
    undefined,
    TOOL_HOSTS.temporal,
  ],
  ["streambot", 27, "Sr", "Streambot", "product", 10, 4],
  ["browser", 28, "Br", "Browser", "product", 5, 5],
  ["orange", 29, "Or", "Orange", "product", 6, 5],
  ["antispam", 30, "As", "Antispam", "product", 7, 5],
  ["finance", 31, "Fn", "Finance", "product", 8, 5],
  ["mailbox", 32, "Mb", "Mailbox", "product", 9, 5],
  [
    "support",
    50,
    "Su",
    "Support",
    "product",
    10,
    5,
    "toolkit support list --limit 10",
  ],

  // The Storm (5) — Center block Row 6, Cols 5–9
  ["minecraft", 33, "Mc", "Minecraft", "storm", 5, 6, "toolkit mc status"],
  ["storm-forum", 34, "Sf", "Storm Forum", "storm", 6, 6],
  ["storm-brain", 35, "Sb", "Storm Brain", "storm", 7, 6],
  ["storm-stats", 36, "Ss", "Storm Stats", "storm", 8, 6],
  ["storm-account", 37, "Sa", "Storm Acct", "storm", 9, 6],

  // Platform Core (6) — Right p-block tower Cols 11–13 (1 + 2 + 3)
  [
    "gitops",
    38,
    "Gt",
    "GitOps",
    "platform",
    13,
    1,
    undefined,
    TOOL_HOSTS.argocd,
  ],
  [
    "ci",
    39,
    "Ci",
    "Woodpecker",
    "platform",
    12,
    2,
    "toolkit ci load",
    TOOL_HOSTS.woodpecker,
  ],
  [
    "observability",
    40,
    "Ob",
    "Observability",
    "platform",
    13,
    2,
    undefined,
    TOOL_HOSTS.grafana,
  ],
  ["storage", 41, "Sg", "Storage", "platform", 11, 3],
  ["networking", 42, "Nw", "Networking", "platform", 12, 3],
  ["platform-services", 43, "Ps", "Platform", "platform", 13, 3],
];

const DETACHED_ROWS: readonly DetachedRow[] = [
  // Detached Row 1: Data Layers (3) — Cols 5, 6, 7
  ["delivery-data", 44, "Dd", "Delivery Data", 1, 5],
  ["delivery-control-plane", 45, "Dc", "Delivery CP", 1, 6],
  ["temporal-data", 46, "Td", "Temporal Data", 1, 7],

  // Detached Row 2: Cluster Baselines (3) — Cols 5, 6, 7
  ["cluster-admission", 47, "Ca", "Admission", 2, 5],
  ["cluster-platform", 48, "Cp", "Platform Base", 2, 6],
  ["cluster-observability", 49, "Co", "Obs Base", 2, 7],
];

function buildSpecs(): Readonly<Record<string, PeriodicElementSpec>> {
  const specs: Record<string, PeriodicElementSpec> = {};
  for (const [id, n, sym, name, cat, col, row, cmd, url] of MAIN_ROWS) {
    specs[id] = {
      atomicNumber: n,
      symbol: sym,
      shortName: name,
      category: cat,
      placement: { kind: "main", col, row },
      toolkitCommand: cmd ?? `toolkit ops inspect ${id}`,
      ...(url === undefined ? {} : { externalUrl: url }),
    };
  }
  for (const [id, n, sym, name, row, col] of DETACHED_ROWS) {
    specs[id] = {
      atomicNumber: n,
      symbol: sym,
      shortName: name,
      category: "platform",
      placement: { kind: "detached", detachedRow: row, col },
      toolkitCommand: `toolkit ops inspect ${id}`,
    };
  }
  return specs;
}

/**
 * Canonical Concept A v2 periodic-table coordinates, 1–2 letter symbols,
 * non-truncating short labels, and read-only `$ toolkit` commands for every
 * service in `packages/ops-model/services.json`.
 */
export const PERIODIC_ELEMENT_SPECS: Readonly<
  Record<string, PeriodicElementSpec>
> = buildSpecs();
