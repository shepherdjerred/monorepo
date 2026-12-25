import type { Hono } from "hono";
import { z } from "zod";
import { AccessibilitySnapshotInputSchema } from "#contract/accessibility-schemas.ts";
import { CreateReportInputSchema } from "#contract/report-schemas.ts";
import {
  ActionInputSchema,
  type ActionKind,
  AddInitScriptInputSchema,
  EvaluateInputSchema,
  FrameInputSchema,
  NavigateInputSchema,
  NetworkFilterSchema,
  OpenTabInputSchema,
  ScreenshotInputSchema,
  SnapshotInputSchema,
  WaitInputSchema,
} from "#contract/schemas.ts";
import type { BrowserManager } from "#core/manager.ts";
import { ELEMENT_REF_RE } from "#core/tab-actions.ts";
import {
  readOptionalJson,
  type ScopeResolver,
  withScope,
} from "./rest-shim-helpers.ts";

const EvaluateRestBodySchema = z.object({
  expression: z.string().min(1),
  timeoutMs: z.number().int().min(200).max(60_000).optional(),
});

const InitScriptRestBodySchema = z.object({
  script: z.string().min(1),
});

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.trunc(num) : undefined;
}

function elementTarget(selectorOrRef: string): {
  readonly ref?: string;
  readonly selector?: string;
} {
  return ELEMENT_REF_RE.test(selectorOrRef)
    ? { ref: selectorOrRef }
    : { selector: selectorOrRef };
}

/** What a checked action did, in the shape PinchTab clients already read. */
const ACTION_RESULT_KEYS: Readonly<Record<ActionKind, string>> = {
  click: "clicked",
  dblclick: "doubleClicked",
  fill: "filled",
  type: "typed",
  press: "pressed",
  hover: "hovered",
  select: "selected",
  check: "checked",
  uncheck: "unchecked",
  scroll: "scrolled",
  focus: "focused",
};

const ElementReadQuerySchema = z.object({
  selector: z.string().min(1),
  /** Missing elements are errors; always so after an accessibility snapshot. */
  checked: z.enum(["true", "false"]).optional(),
});

function mountAccessibilityRoutes(
  app: Hono,
  manager: BrowserManager,
  resolveScope: ScopeResolver,
): void {
  app.get("/v1/tabs/:tabId/capture", (c) =>
    withScope(c, resolveScope, async (scope) =>
      c.json(await manager.capture(scope, c.req.param("tabId"))),
    ),
  );

  for (const field of ["visible", "enabled"] as const) {
    app.get(`/v1/tabs/:tabId/${field}`, (c) =>
      withScope(c, resolveScope, async (scope) => {
        const { selector, checked } = ElementReadQuerySchema.parse(
          c.req.query(),
        );
        const tabId = c.req.param("tabId");
        if (
          checked !== "true" &&
          !manager.usesAccessibilityRefs(scope, tabId)
        ) {
          const res = await manager.queryElement(scope, {
            tabId,
            ...elementTarget(selector),
          });
          return c.json({ [field]: res[field] });
        }
        const state = await manager.readElementState(scope, {
          tabId,
          target: selector,
        });
        if (field === "enabled") return c.json({ enabled: state.enabled });
        return c.json({
          visible: state.visible,
          ...(state.onScreen === undefined ? {} : { onScreen: state.onScreen }),
        });
      }),
    );
  }

  app.get("/v1/tabs/:tabId/attr", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const { selector, checked } = ElementReadQuerySchema.parse(c.req.query());
      const attribute = z.string().min(1).parse(c.req.query("name"));
      const tabId = c.req.param("tabId");
      const res =
        checked === "true" || manager.usesAccessibilityRefs(scope, tabId)
          ? await manager.readElementState(scope, {
              tabId,
              target: selector,
              attribute,
            })
          : await manager.queryElement(scope, {
              tabId,
              ...elementTarget(selector),
              attribute,
            });
      return c.json({ value: res.attributeValue });
    }),
  );
}

function mountTabReadRoutes(
  app: Hono,
  manager: BrowserManager,
  resolveScope: ScopeResolver,
): void {
  mountAccessibilityRoutes(app, manager, resolveScope);

  app.get("/v1/tabs/:tabId/html", (c) =>
    withScope(c, resolveScope, async (scope) =>
      c.json(await manager.getHtml(scope, c.req.param("tabId"))),
    ),
  );

  app.get("/v1/tabs/:tabId/network", (c) =>
    withScope(c, resolveScope, (scope) => {
      const urlContains = c.req.query("urlContains") ?? c.req.query("filter");
      const limit = parseOptionalInt(c.req.query("limit"));
      const parsed = NetworkFilterSchema.parse({
        tabId: c.req.param("tabId"),
        ...(urlContains !== undefined && urlContains.length > 0
          ? { urlContains }
          : {}),
        ...(limit === undefined ? {} : { limit }),
        clear: c.req.query("clear") === "true",
      });
      return Promise.resolve(
        c.json({ entries: manager.networkCapture(scope, parsed) }),
      );
    }),
  );

  app.get("/v1/tabs/:tabId/snapshot", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const depth = parseOptionalInt(c.req.query("depth"));
      const maxChars = parseOptionalInt(c.req.query("maxChars"));
      const selector = c.req.query("selector");
      const mode = z
        .enum(["aria", "accessibility"])
        .default("aria")
        .parse(c.req.query("mode"));
      if (mode === "accessibility") {
        const rawDepth = c.req.query("depth");
        return c.json(
          await manager.accessibilitySnapshot(
            scope,
            AccessibilitySnapshotInputSchema.parse({
              tabId: c.req.param("tabId"),
              ...(selector === undefined ? {} : { selector }),
              ...(rawDepth === undefined ? {} : { depth: Number(rawDepth) }),
            }),
          ),
        );
      }
      const parsed = SnapshotInputSchema.parse({
        tabId: c.req.param("tabId"),
        interactive:
          c.req.query("interactive") === "true" ||
          c.req.query("filter") === "interactive",
        diff: c.req.query("diff") === "true",
        nodeMetadata: true,
        ...(selector !== undefined && selector.length > 0 ? { selector } : {}),
        ...(depth === undefined ? {} : { depth }),
        ...(maxChars === undefined ? {} : { maxChars }),
      });
      return c.json(await manager.snapshot(scope, parsed));
    }),
  );

  app.get("/v1/tabs/:tabId/screenshot", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const parsed = ScreenshotInputSchema.parse({
        tabId: c.req.param("tabId"),
        format: c.req.query("format") === "jpeg" ? "jpeg" : "png",
        fullPage: c.req.query("fullPage") === "true",
      });
      const shot = await manager.screenshot(scope, parsed);
      if (c.req.query("raw") === "true") {
        const bytes = Buffer.from(shot.dataBase64, "base64");
        return new Response(bytes, {
          status: 200,
          headers: {
            "content-type": shot.format === "jpeg" ? "image/jpeg" : "image/png",
          },
        });
      }
      return c.json(shot);
    }),
  );
}

export function mountTabRestShim(
  app: Hono,
  manager: BrowserManager,
  resolveScope: ScopeResolver,
): void {
  app.post("/v1/tabs/open", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const parsed = OpenTabInputSchema.parse(await c.req.json());
      const tab = await manager.openTab(scope, parsed);
      return c.json({ ...tab, tabId: tab.id });
    }),
  );

  app.post("/v1/tabs/:tabId/navigate", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const raw = await readOptionalJson(c.req.raw);
      const parsed = NavigateInputSchema.parse({
        ...(typeof raw === "object" && raw !== null ? raw : {}),
        tabId: c.req.param("tabId"),
      });
      return c.json(await manager.navigate(scope, parsed));
    }),
  );

  app.post("/v1/tabs/:tabId/init-script", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const raw = InitScriptRestBodySchema.parse(await c.req.json());
      const parsed = AddInitScriptInputSchema.parse({
        tabId: c.req.param("tabId"),
        script: raw.script,
      });
      return c.json(await manager.addInitScript(scope, parsed));
    }),
  );

  app.post("/v1/tabs/:tabId/evaluate", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const raw = EvaluateRestBodySchema.parse(await c.req.json());
      const parsed = EvaluateInputSchema.parse({
        tabId: c.req.param("tabId"),
        expression: raw.expression,
        ...(raw.timeoutMs === undefined ? {} : { timeoutMs: raw.timeoutMs }),
      });
      return c.json(await manager.evaluate(scope, parsed));
    }),
  );

  app.post("/v1/tabs/:tabId/wait", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const raw = await readOptionalJson(c.req.raw);
      const parsed = WaitInputSchema.parse({
        ...(typeof raw === "object" && raw !== null ? raw : {}),
        tabId: c.req.param("tabId"),
      });
      return c.json(await manager.wait(scope, parsed));
    }),
  );

  app.post("/v1/tabs/:tabId/action", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const raw = await readOptionalJson(c.req.raw);
      const parsed = ActionInputSchema.parse({
        ...(typeof raw === "object" && raw !== null ? raw : {}),
        tabId: c.req.param("tabId"),
      });
      const result = await manager.action(scope, parsed);
      return c.json({
        ...result,
        success: result.ok,
        result: {
          clicked: result.kind === "click" && result.ok,
          [ACTION_RESULT_KEYS[result.kind]]: result.ok,
          ...(result.postState === undefined
            ? {}
            : { postState: result.postState }),
        },
      });
    }),
  );

  app.post("/v1/tabs/:tabId/report", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const { reason } = CreateReportInputSchema.omit({ tabId: true }).parse(
        await readOptionalJson(c.req.raw),
      );
      const tabId = c.req.param("tabId");
      return c.json({
        reportId: await manager.reports.create(scope, { tabId, reason }),
      });
    }),
  );

  app.post("/v1/tabs/:tabId/frame", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const raw = await readOptionalJson(c.req.raw);
      const parsed = FrameInputSchema.parse({
        ...(typeof raw === "object" && raw !== null ? raw : {}),
        tabId: c.req.param("tabId"),
      });
      const result = await manager.switchFrame(scope, parsed);
      return c.json({
        ...result,
        frame: { frameUrl: result.frameUrl },
      });
    }),
  );

  app.post("/v1/tabs/:tabId/close", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const { keepLastHeadedPage } = z
        .object({ keepLastHeadedPage: z.boolean().default(false) })
        .parse(await readOptionalJson(c.req.raw));
      return c.json(
        await manager.closeTabUnlessLast(
          scope,
          c.req.param("tabId"),
          keepLastHeadedPage,
        ),
      );
    }),
  );

  mountTabReadRoutes(app, manager, resolveScope);
}
