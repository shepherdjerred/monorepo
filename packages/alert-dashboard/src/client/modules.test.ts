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

  it("groups the primary navigation into 5 groups (Overview, Operations, Engineering, AI & Agents, Security & Storm)", () => {
    expect(
      registry.navGroups.map((group) => ({
        label: group.label,
        items: group.items.map((item) => `${item.label} ${item.to}`),
      })),
    ).toEqual([
      {
        label: "Overview",
        items: ["Home /", "Investigate /investigate"],
      },
      {
        label: "Operations",
        items: [
          "Alerts /alerts",
          "Incidents /incidents",
          "Reports /reports",
          "Maintenance /maintenance",
          "System /system",
        ],
      },
      {
        label: "Engineering",
        items: [
          "Flow /flow",
          "Merge /merge",
          "Renovate /renovate",
          "Code review /code-review",
          "Monorepo /monorepo",
        ],
      },
      {
        label: "AI & Agents",
        items: [
          "Agents /agents",
          "LLM Console /llm",
          "Browsers /browsers",
          "Experiments /experiments",
        ],
      },
      {
        label: "Security & Storm",
        items: [
          "Security /security",
          "The Storm /the-storm",
          "Promotion /promotion",
        ],
      },
    ]);
  });

  it("keeps every route in registry.nav for the command palette, including secondary pages hidden from the sidebar", () => {
    expect(registry.nav.map((item) => item.title)).toEqual([
      "Home",
      "Investigate",
      "Active alerts",
      "Reports",
      "Maintenance",
      "System",
      "Flow",
      "Renovate",
      "Code review",
      "Monorepo",
      "The Storm overview",
      "Promotion",
      "Cluster",
      "Services",
      "Product",
      "Review",
      "House",
      "History",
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

  it("omits sidebar: false entries from navGroups while keeping them in nav, and applies groupOrder and sidebarOrder", () => {
    const resolved = resolveModules(
      [
        core,
        module({
          nav: [
            {
              label: "Second",
              group: "Beta",
              icon: GaugeIcon,
              path: "second",
              sidebarOrder: 20,
            },
            {
              label: "Hidden",
              group: "Beta",
              icon: GaugeIcon,
              path: "hidden",
              sidebar: false,
            },
            {
              label: "First",
              group: "Beta",
              icon: GaugeIcon,
              path: "first",
              sidebarOrder: 10,
            },
            {
              label: "AlphaItem",
              group: "Alpha",
              icon: GaugeIcon,
              path: "alpha",
            },
          ],
        }),
      ],
      { groupOrder: ["Alpha", "Beta"] },
    );
    expect(
      resolved.navGroups.map((group) => ({
        label: group.label,
        items: group.items.map((item) => item.label),
      })),
    ).toEqual([
      { label: "Alpha", items: ["AlphaItem"] },
      { label: "Beta", items: ["First", "Second"] },
      { label: "Notes", items: ["Notes"] },
    ]);
    expect(resolved.nav.map((item) => item.to)).toContain("/notes/hidden");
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
    expect(resolveActiveNavTarget("/system", registry.navGroups)).toBe(
      "/system",
    );
    expect(
      resolveActiveNavTarget("/incidents/INC-12", registry.navGroups),
    ).toBe("/incidents");
    expect(resolveActiveNavTarget("/llm/traces", registry.navGroups)).toBe(
      "/llm",
    );
    expect(
      resolveActiveNavTarget("/browsers/reports/rep-1", registry.navGroups),
    ).toBe("/browsers");
    expect(resolveActiveNavTarget("/security", registry.navGroups)).toBe(
      "/security",
    );
    expect(resolveActiveNavTarget("/security/", registry.navGroups)).toBe(
      "/security",
    );
    expect(
      resolveActiveNavTarget("/security/findings", registry.navGroups),
    ).toBe("/security");
    expect(
      resolveActiveNavTarget("/security/findings/", registry.navGroups),
    ).toBe("/security");
    expect(
      resolveActiveNavTarget("/security/monorepo", registry.navGroups),
    ).toBe("/security");
    expect(
      resolveActiveNavTarget("/security/monorepo/findings", registry.navGroups),
    ).toBe("/security");
    expect(
      resolveActiveNavTarget("/history", registry.navGroups),
    ).toBeUndefined();
    expect(
      resolveActiveNavTarget("/services/scout-for-lol", registry.navGroups),
    ).toBeUndefined();
    expect(
      resolveActiveNavTarget("/security-other", registry.navGroups),
    ).toBeUndefined();
    expect(
      resolveActiveNavTarget("/unknown", registry.navGroups),
    ).toBeUndefined();
  });
});
