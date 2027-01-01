import { z } from "zod";

export const UI_CATALOG_VERSION = 2;

export const ALLOWED_SVG_COMPONENTS = [
  "Svg",
  "SvgG",
  "SvgDefs",
  "SvgLinearGradient",
  "SvgRadialGradient",
  "SvgStop",
  "SvgMarker",
  "SvgClipPath",
  "SvgRect",
  "SvgCircle",
  "SvgEllipse",
  "SvgLine",
  "SvgPolyline",
  "SvgPolygon",
  "SvgPath",
  "SvgText",
  "SvgTspan",
] as const;

export const ALLOWED_UI_COMPONENTS = [
  "Fragment",
  "Box",
  "Stack",
  "Row",
  "Grid",
  "Card",
  "Stage",
  "Divider",
  "Text",
  "Heading",
  "Badge",
  "Metric",
  "Callout",
  "Legend",
  "Button",
  "Slider",
  "Toggle",
  "Checkbox",
  "Select",
  "SegmentedControl",
  "StepRail",
  "PlaybackControls",
  "TextInput",
  "Tabs",
  "TabPanel",
  "Accordion",
  "Table",
  "Chart",
  "Math",
  "Map",
  "Progress",
  "KeyValueList",
  "Checklist",
  "Timeline",
  ...ALLOWED_SVG_COMPONENTS,
] as const;

export const AllowedUiComponentSchema = z.enum(ALLOWED_UI_COMPONENTS);
export type AllowedUiComponent = z.infer<typeof AllowedUiComponentSchema>;

export const ALLOWED_UI_COMPONENT_SET: ReadonlySet<string> = new Set(
  ALLOWED_UI_COMPONENTS,
);

export const ALLOWED_SVG_COMPONENT_SET: ReadonlySet<string> = new Set(
  ALLOWED_SVG_COMPONENTS,
);

export const LOWERCASE_SVG_TAG_MAP: Readonly<
  Record<string, (typeof ALLOWED_SVG_COMPONENTS)[number]>
> = {
  svg: "Svg",
  g: "SvgG",
  defs: "SvgDefs",
  linearGradient: "SvgLinearGradient",
  radialGradient: "SvgRadialGradient",
  stop: "SvgStop",
  marker: "SvgMarker",
  clipPath: "SvgClipPath",
  rect: "SvgRect",
  circle: "SvgCircle",
  ellipse: "SvgEllipse",
  line: "SvgLine",
  polyline: "SvgPolyline",
  polygon: "SvgPolygon",
  path: "SvgPath",
  text: "SvgText",
  tspan: "SvgTspan",
};

export type UiNode = {
  readonly id: string;
  readonly type: AllowedUiComponent;
  readonly props: Record<string, unknown>;
  readonly events?: readonly string[] | undefined;
  readonly children?: readonly (string | UiNode)[] | undefined;
};

export const UiNodeSchema: z.ZodType<UiNode> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    type: AllowedUiComponentSchema,
    props: z.record(z.string(), z.unknown()),
    events: z.array(z.string().min(1)).readonly().optional(),
    children: z
      .array(z.union([z.string(), UiNodeSchema]))
      .readonly()
      .optional(),
  }),
);

export const UiHostActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("send"),
    text: z.string().min(1),
    payload: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    kind: z.literal("request_approval"),
    approvalKind: z.enum([
      "credential_exec",
      "credential_browser_fill",
      "send_imessage",
      "send_email",
    ]),
    summary: z.string().min(1),
    details: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("copy"),
    text: z.string(),
  }),
  z.object({
    kind: z.literal("persist_state"),
    patch: z.record(z.string(), z.unknown()),
  }),
]);
export type UiHostAction = z.infer<typeof UiHostActionSchema>;
