import { GaugeIcon } from "lucide-react";
import { describe, expect, it } from "vitest";

import { createClientRegistry } from "./modules.ts";
import {
  checkNavTargets,
  CORE_MODULE_ID,
  resolveActiveNavTarget,
  resolveModules,
  type ClientModule,
} from "./platform/module.ts";

function module(overrides: Partial<ClientModule>): ClientModule {
  return {
    id: "notes",
    title: "Notes",
    icon: GaugeIcon,
    basePath: "/notes",
    nav: [{ label: "Notes", icon: GaugeIcon, path: "" }],
    ...overrides,
  };
}

const core = module({ id: CORE_MODULE_ID, basePath: "" });
const registry = createClientRegistry(true);

describe("the composed module registry", () => {
  it("omits the Experiments navigation until the service is configured", () => {
    const prepared = createClientRegistry(false);
    expect(prepared.modules.map((entry) => entry.id)).not.toContain(
      "experiments",
    );
    expect(prepared.nav.map((item) => item.to)).not.toContain("/experiments");
  });

  it("groups the primary navigation under Ops, Alerts, The Storm, and Security", () => {
    expect(
      registry.navGroups.map((group) => ({
        label: group.label,
        items: group.items.map((item) => `${item.label} ${item.to}`),
      })),
    ).toEqual([
      {
        label: "Ops",
        items: [
          "Home /",
          "Investigate /investigate",
          "Cluster /cluster",
          "Services /services",
          "Monorepo /monorepo",
          "Code review /code-review",
          "Flow /flow",
          "Renovate /renovate",
          "Product /product",
          "AI /ai",
          "Maintenance /maintenance",
          "Review /review",
          "Reports /reports",
          "Merge /merge",
          "Agents /agents",
          "Browsers /browsers",
          "LLM Console /llm",
          "Experiments /experiments",
        ],
      },
      {
        label: "Alerts",
        items: [
          "Active /alerts",
          "House /house",
          "History /history",
          "System /system",
          "Incidents /incidents",
        ],
      },
      {
        label: "The Storm",
        items: ["Overview /the-storm", "Promotion /promotion"],
      },
      {
        label: "Security",
        items: ["Attack surface /security", "Findings /security/findings"],
      },
    ]);
  });

  it("lists every module's navigation entries in module declaration order, with full names", () => {
    expect(registry.nav.map((item) => item.title)).toEqual([
      "Home",
      "Investigate",
      "Cluster",
      "Services",
      "Monorepo",
      "Code review",
      "Flow",
      "Renovate",
      "Product",
      "AI",
      "Maintenance",
      "Review",
      "Reports",
      "Active alerts",
      "House",
      "History",
      "System",
      "The Storm overview",
      "Promotion",
      "Open incidents",
      "Merge queue",
      "Agents",
      "Browsers",
      "LLM Console",
      "Security attack surface",
      "Security findings",
      "Experiments",
    ]);
  });

  it("has unique module ids and nav targets", () => {
    const ids = registry.modules.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    const targets = registry.nav.map((item) => item.to);
    expect(new Set(targets).size).toBe(targets.length);
  });
});

describe("module validation", () => {
  it("prefixes a module's nav with its basePath", () => {
    const resolved = resolveModules([core, module({})]);
    expect(resolved.nav.map((item) => item.to)).toEqual(["/", "/notes"]);
  });

  it("groups a nav entry under its module title unless it names a group", () => {
    const resolved = resolveModules([
      core,
      module({
        nav: [
          { label: "Notes", icon: GaugeIcon, path: "" },
          { label: "Tags", group: "Library", icon: GaugeIcon, path: "tags" },
          {
            label: "Archive",
            title: "Notes archive",
            icon: GaugeIcon,
            path: "archive",
          },
        ],
      }),
      module({
        id: "journal",
        title: "Journal",
        basePath: "/journal",
        nav: [{ label: "Entries", group: "Notes", icon: GaugeIcon, path: "" }],
      }),
    ]);
    expect(
      resolved.navGroups.map((group) => ({
        label: group.label,
        items: group.items.map((item) => item.to),
      })),
    ).toEqual([
      { label: "Notes", items: ["/", "/notes", "/notes/archive", "/journal"] },
      { label: "Library", items: ["/notes/tags"] },
    ]);
    expect(resolved.nav.map((item) => `${item.group}: ${item.title}`)).toEqual([
      "Notes: Notes",
      "Notes: Notes",
      "Library: Tags",
      "Notes: Notes archive",
      "Notes: Entries",
    ]);
  });

  it("rejects a blank nav group", () => {
    expect(() =>
      resolveModules([
        module({
          nav: [{ label: "Notes", group: " ", icon: GaugeIcon, path: "" }],
        }),
      ]),
    ).toThrow('Module "notes" nav entry "Notes" has a blank group');
    expect(() => resolveModules([module({ title: "" })])).toThrow(
      "has a blank group",
    );
  });

  it("rejects the same nav target declared twice", () => {
    expect(() =>
      resolveModules([
        module({
          nav: [
            { label: "Notes", icon: GaugeIcon, path: "" },
            { label: "All notes", icon: GaugeIcon, path: "" },
          ],
        }),
      ]),
    ).toThrow('Nav entry "/notes" is declared by both "notes" and "notes"');
  });

  it("rejects a nav entry that points at no declared route", () => {
    const archive = resolveModules([
      module({
        nav: [{ label: "Archive", icon: GaugeIcon, path: "archive" }],
      }),
    ]);
    expect(() => {
      checkNavTargets(archive, new Set(["/notes"]));
    }).toThrow(
      'Nav entry "/notes/archive" of "notes" points at no declared route',
    );
    const entry = resolveModules([
      module({
        nav: [{ label: "Entry", icon: GaugeIcon, path: "entries" }],
      }),
    ]);
    expect(() => {
      checkNavTargets(entry, new Set(["/notes/entries/$id"]));
    }).toThrow("points at no declared route");
  });

  it("rejects duplicate module ids", () => {
    expect(() =>
      resolveModules([module({}), module({ basePath: "/other" })]),
    ).toThrow('Duplicate module id "notes"');
  });

  it("lets only the core module use an empty basePath", () => {
    expect(() => resolveModules([core, module({ basePath: "" })])).toThrow(
      "only the core module may use",
    );
    expect(() =>
      resolveModules([module({ id: CORE_MODULE_ID, basePath: "/core" })]),
    ).toThrow('The core module must use basePath ""');
  });

  it("rejects two modules claiming the same basePath", () => {
    expect(() =>
      resolveModules([module({ nav: [] }), module({ id: "journal", nav: [] })]),
    ).toThrow('basePath "/notes" is claimed by both "notes" and "journal"');
  });

  it("rejects a basePath the server answers itself", () => {
    expect(() => resolveModules([module({ basePath: "/api" })])).toThrow(
      "is served by the server",
    );
  });

  it("rejects absolute and wildcard nav paths", () => {
    expect(() =>
      resolveModules([
        module({ nav: [{ label: "E", icon: GaugeIcon, path: "/entries" }] }),
      ]),
    ).toThrow("must be relative");
    expect(() =>
      resolveModules([
        module({ nav: [{ label: "E", icon: GaugeIcon, path: "*" }] }),
      ]),
    ).toThrow("must be relative");
  });
});

describe("resolveActiveNavTarget", () => {
  it("picks the single most-specific matching sidebar item", () => {
    expect(resolveActiveNavTarget("/", registry.navGroups)).toBe("/");
    expect(resolveActiveNavTarget("/history", registry.navGroups)).toBe(
      "/history",
    );
    expect(
      resolveActiveNavTarget("/services/scout-for-lol", registry.navGroups),
    ).toBe("/services");
    expect(resolveActiveNavTarget("/security", registry.navGroups)).toBe(
      "/security",
    );
    expect(resolveActiveNavTarget("/security/", registry.navGroups)).toBe(
      "/security",
    );
    expect(
      resolveActiveNavTarget("/security/findings", registry.navGroups),
    ).toBe("/security/findings");
    expect(
      resolveActiveNavTarget("/security/findings/", registry.navGroups),
    ).toBe("/security/findings");
    expect(
      resolveActiveNavTarget("/security/monorepo", registry.navGroups),
    ).toBe("/security");
    expect(
      resolveActiveNavTarget("/security/monorepo/findings", registry.navGroups),
    ).toBe("/security");
    expect(
      resolveActiveNavTarget("/security-other", registry.navGroups),
    ).toBeUndefined();
    expect(
      resolveActiveNavTarget("/unknown", registry.navGroups),
    ).toBeUndefined();
  });
});
