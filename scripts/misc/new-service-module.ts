import {
  serviceCamelCase,
  servicePascalCase,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import type { RegistrationEdit } from "./new-service-registrations.ts";
import { insertBefore } from "./new-service/registration-helpers.ts";

/**
 * `--kind module`: scaffolds a first-party Hub module inside
 * `packages/alert-dashboard/src/modules/<name>/` with zero new Docker images,
 * Helm charts, Argo Applications, or Delivery registrations.
 */

const HUB_ROOT = "packages/alert-dashboard";

function moduleClientSource(options: ResolvedServiceScaffoldSpec): string {
  const { name, title } = options;
  const camel = serviceCamelCase(name);
  const pascal = servicePascalCase(name);
  return `import { LayersIcon } from "lucide-react";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";

import type { ClientModule } from "#client/platform/module.ts";

export const ${pascal}Page = queryComponent(
  "hub-${name}:${pascal}Page",
  async () => {
    const mod = await import("./page.tsx");
    return { default: mod.${pascal}Page };
  },
);

export const ${camel}ClientModule: ClientModule = {
  id: "${name}",
  title: ${JSON.stringify(title)},
  icon: LayersIcon,
  basePath: "/${name}",
  nav: [
    {
      label: ${JSON.stringify(title)},
      title: ${JSON.stringify(title)},
      group: "Ops",
      icon: LayersIcon,
      path: "",
      keywords: ["${name}"],
    },
  ],
};
`;
}

function modulePageSource(options: ResolvedServiceScaffoldSpec): string {
  const { name, title } = options;
  const pascal = servicePascalCase(name);
  return `import { HeaderBar, Section, State } from "@shepherdjerred/console-ui";

export function ${pascal}Page(): React.JSX.Element {
  return (
    <main id="main">
      <title>{${JSON.stringify(`${title} · Hub`)}}</title>
      <HeaderBar title={${JSON.stringify(title)}} />
      <Section title="Overview">
        <State kind="empty">
          {${JSON.stringify(`${title} module is ready under /${name}.`)}}
        </State>
      </Section>
    </main>
  );
}
`;
}

function moduleServerSource(options: ResolvedServiceScaffoldSpec): string {
  const { name } = options;
  const pascal = servicePascalCase(name);
  return `import type { ServerModule } from "#server/platform/module";

export function create${pascal}ServerModule(): ServerModule {
  return {
    id: "${name}",
    register(app) {
      app.get("/api/${name}/health", (context) =>
        context.json({ module: "${name}", status: "ok" }),
      );
    },
  };
}
`;
}

function moduleServerTestSource(options: ResolvedServiceScaffoldSpec): string {
  const { name } = options;
  const pascal = servicePascalCase(name);
  return `import { Hono } from "hono";
import { expect, test } from "vitest";
import { create${pascal}ServerModule } from "./server.ts";

test("registers the ${name} health endpoint", async () => {
  const app = new Hono();
  create${pascal}ServerModule().register(app);
  const response = await app.request("/api/${name}/health");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ module: "${name}", status: "ok" });
});
`;
}

const MODULE_CONFORMANCE_TEST = `import { expect, test } from "vitest";
import { conformanceProblems } from "@shepherdjerred/console-ui/testing";

test("follows the console-ui vocabulary", async () => {
  expect(await conformanceProblems(import.meta.dirname)).toEqual([]);
});
`;

function moduleBrowserTestSource(options: ResolvedServiceScaffoldSpec): string {
  const { name, title } = options;
  const pascal = servicePascalCase(name);
  return `import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import "@shepherdjerred/console-ui/styles/index.css";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { ${pascal}Page } from "./page.tsx";

test.each(THEMES)("renders ${name} without axe violations in %s mode", async (theme) => {
  setTheme(theme);
  await setViewport(VIEWPORTS.desktop);
  const screen = await render(<${pascal}Page />);
  await expect.element(screen.getByText(${JSON.stringify(title)})).toBeVisible();
  expectNoHorizontalOverflow();
  await expectNoAxeViolations();
});
`;
}

function moduleNegativeFixture(options: ResolvedServiceScaffoldSpec): string {
  const pascal = servicePascalCase(options.name);
  return `import "../src/domain/alert.ts";

export const illegal${pascal}ModuleDependency = true;
`;
}

export function hubModuleFiles(
  options: ResolvedServiceScaffoldSpec,
): Readonly<Record<string, string>> {
  const base = `${HUB_ROOT}/src/modules/${options.name}`;
  return {
    [`${base}/client.tsx`]: moduleClientSource(options),
    [`${base}/page.tsx`]: modulePageSource(options),
    [`${base}/server.ts`]: moduleServerSource(options),
    [`${base}/server.test.ts`]: moduleServerTestSource(options),
    [`${base}/conformance.test.ts`]: MODULE_CONFORMANCE_TEST,
    [`${base}/page.browser.test.tsx`]: moduleBrowserTestSource(options),
    [`${HUB_ROOT}/architecture-fixtures/modules-${options.name}-imports-domain.ts`]:
      moduleNegativeFixture(options),
  };
}

export function hubModuleRegistrationEdits(
  options: ResolvedServiceScaffoldSpec,
): readonly RegistrationEdit[] {
  const { name } = options;
  const camel = serviceCamelCase(name);
  const pascal = servicePascalCase(name);
  return [
    {
      file: `${HUB_ROOT}/architecture.config.ts`,
      apply: (text) => {
        if (text.includes(`"${name}"`)) {
          throw new Error(
            `${HUB_ROOT}/architecture.config.ts already declares module "${name}"`,
          );
        }
        return insertBefore(
          text,
          "];\n\n/** The core module's inner layers",
          `  "${name}",\n`,
          `${HUB_ROOT}/architecture.config.ts`,
        );
      },
    },
    {
      file: `${HUB_ROOT}/src/client/modules.ts`,
      apply: (text) => {
        const withImport = insertBefore(
          text,
          'import { coreModule } from "./core-module.ts";',
          `import { ${camel}ClientModule } from "../modules/${name}/client.tsx";\n`,
          `${HUB_ROOT}/src/client/modules.ts`,
        );
        return withImport.replaceAll(
          "securityClientModule,\n",
          `securityClientModule,\n          ${camel}ClientModule,\n`,
        );
      },
    },
    {
      file: `${HUB_ROOT}/src/client/router.tsx`,
      apply: (text) => {
        const withImport = insertBefore(
          text,
          'import { TraceDetailPage, TracesListPage } from "#modules/traces/client.tsx";',
          `import { ${pascal}Page } from "#modules/${name}/client.tsx";\n`,
          `${HUB_ROOT}/src/client/router.tsx`,
        );
        const withRoute = insertBefore(
          withImport,
          "export const routeTree = rootRoute.addChildren([",
          `// ${options.title.replaceAll(/[\r\n]+/gu, " ")}.\nconst ${camel}Route = createRoute({\n  ...route("/${name}"),\n  component: routePage(${pascal}Page),\n});\n\n`,
          `${HUB_ROOT}/src/client/router.tsx`,
        );
        return insertBefore(
          withRoute,
          "  experimentsRoute,\n",
          `  ${camel}Route,\n`,
          `${HUB_ROOT}/src/client/router.tsx`,
        );
      },
    },
    {
      file: `${HUB_ROOT}/src/server/modules.ts`,
      apply: (text) => {
        const withImport = insertBefore(
          text,
          'import { createTracesServerModule } from "../modules/traces/server.ts";',
          `import { create${pascal}ServerModule } from "../modules/${name}/server.ts";\n`,
          `${HUB_ROOT}/src/server/modules.ts`,
        );
        return insertBefore(
          withImport,
          "    createSecurityServerModule({",
          `    create${pascal}ServerModule(),\n`,
          `${HUB_ROOT}/src/server/modules.ts`,
        );
      },
    },
  ];
}
