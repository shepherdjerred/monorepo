import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import type { KeyboardEvent, ReactNode, SVGAttributes } from "react";
import {
  propOptionalNumber,
  propString,
  renderChildren,
  type UiRenderContext,
} from "#src/react/node-props.ts";
import { resolveVizColor, scopeSvgId } from "#src/react/viz-colors.ts";

const SAFE_TRANSFORM_RE =
  /^(?:(?:translate|scale|rotate|skewX|skewY|matrix)\([-0-9.,\s]+\)\s*)+$/u;
const SAFE_POINTS_RE = /^[-0-9.,\s]+$/u;
const SAFE_PATH_RE = /^[MmZzLlHhVvCcSsQqTtAa0-9.,\s+-]+$/u;
const SAFE_VIEWBOX_RE = /^[-0-9.\s]+$/u;

const FLOW_CLASSES: Readonly<Record<string, string>> = {
  forward: "iris-viz-flow-forward",
  reverse: "iris-viz-flow-reverse",
  pulse: "iris-viz-pulse",
};

function sanitizeTransform(raw: string): string | undefined {
  const trimmed = raw.trim();
  return SAFE_TRANSFORM_RE.test(trimmed) ? trimmed : undefined;
}

function applyStrokeProps(
  p: Record<string, unknown>,
  out: SVGAttributes<SVGElement>,
): void {
  const strokeWidth = propOptionalNumber(p, "strokeWidth");
  if (strokeWidth !== undefined) out.strokeWidth = strokeWidth;
  const strokeOpacity = propOptionalNumber(p, "strokeOpacity");
  if (strokeOpacity !== undefined) out.strokeOpacity = strokeOpacity;
  const dash = propString(p, "strokeDasharray");
  if (dash !== "" && /^[-0-9.,\s]+$/u.test(dash)) out.strokeDasharray = dash;
  const dashOffset = propOptionalNumber(p, "strokeDashoffset");
  if (dashOffset !== undefined) out.strokeDashoffset = dashOffset;
  const cap = propString(p, "strokeLinecap");
  if (cap === "butt" || cap === "round" || cap === "square") {
    out.strokeLinecap = cap;
  }
  const join = propString(p, "strokeLinejoin");
  if (join === "miter" || join === "round" || join === "bevel") {
    out.strokeLinejoin = join;
  }
}

function applyUrlRefs(
  p: Record<string, unknown>,
  scope: string,
  out: SVGAttributes<SVGElement>,
): void {
  const clipPath = resolveVizColor(
    propString(p, "clipPath") || undefined,
    scope,
  );
  if (clipPath?.startsWith("url(#") === true) out.clipPath = clipPath;
  const markerStart = resolveVizColor(
    propString(p, "markerStart") || undefined,
    scope,
  );
  if (markerStart?.startsWith("url(#") === true) out.markerStart = markerStart;
  const markerEnd = resolveVizColor(
    propString(p, "markerEnd") || undefined,
    scope,
  );
  if (markerEnd?.startsWith("url(#") === true) out.markerEnd = markerEnd;
}

function applySvgEvents(
  node: UiNode,
  ctx: UiRenderContext,
  events: ReadonlySet<string>,
  out: SVGAttributes<SVGElement>,
): void {
  if (events.has("onClick")) {
    out.role = "button";
    out.tabIndex = 0;
    out.onClick = () => {
      ctx.dispatchEvent(node.id, "onClick", []);
    };
    out.onKeyDown = (event: KeyboardEvent<SVGElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        ctx.dispatchEvent(node.id, "onClick", []);
      }
    };
  }
  if (events.has("onMouseEnter")) {
    out.onMouseEnter = () => {
      ctx.dispatchEvent(node.id, "onMouseEnter", []);
    };
  }
  if (events.has("onMouseLeave")) {
    out.onMouseLeave = () => {
      ctx.dispatchEvent(node.id, "onMouseLeave", []);
    };
  }
}

function buildPresentationProps(
  node: UiNode,
  ctx: UiRenderContext,
): SVGAttributes<SVGElement> {
  const p = node.props;
  const scope = ctx.widgetScopeId;
  const flow = FLOW_CLASSES[propString(p, "flow").toLowerCase()] ?? "";
  const events = new Set(node.events);
  const classNames = [
    "iris-viz-node",
    flow,
    events.has("onClick") ? "iris-viz-clickable" : "",
  ]
    .filter((c) => c !== "")
    .join(" ");

  const out: SVGAttributes<SVGElement> = { className: classNames };

  const fill = resolveVizColor(propString(p, "fill") || undefined, scope);
  if (fill !== undefined) out.fill = fill;
  const stroke = resolveVizColor(propString(p, "stroke") || undefined, scope);
  if (stroke !== undefined) out.stroke = stroke;
  const fillOpacity = propOptionalNumber(p, "fillOpacity");
  if (fillOpacity !== undefined) out.fillOpacity = fillOpacity;
  const opacity = propOptionalNumber(p, "opacity");
  if (opacity !== undefined) out.opacity = opacity;
  const transform = sanitizeTransform(propString(p, "transform"));
  if (transform !== undefined) out.transform = transform;
  const ariaLabel = propString(p, "ariaLabel") || propString(p, "aria-label");
  if (ariaLabel !== "") out["aria-label"] = ariaLabel;

  applyStrokeProps(p, out);
  applyUrlRefs(p, scope, out);
  applySvgEvents(node, ctx, events, out);
  return out;
}

function renderSvgShape(
  node: UiNode,
  ctx: UiRenderContext,
  base: SVGAttributes<SVGElement>,
): ReactNode | undefined {
  const p = node.props;
  const children = renderChildren(node, ctx);
  if (node.type === "SvgRect") {
    return (
      <rect
        {...base}
        x={propOptionalNumber(p, "x")}
        y={propOptionalNumber(p, "y")}
        width={propOptionalNumber(p, "width")}
        height={propOptionalNumber(p, "height")}
        rx={propOptionalNumber(p, "rx")}
        ry={propOptionalNumber(p, "ry")}
      >
        {children}
      </rect>
    );
  }
  if (node.type === "SvgCircle") {
    return (
      <circle
        {...base}
        cx={propOptionalNumber(p, "cx")}
        cy={propOptionalNumber(p, "cy")}
        r={propOptionalNumber(p, "r")}
      >
        {children}
      </circle>
    );
  }
  if (node.type === "SvgEllipse") {
    return (
      <ellipse
        {...base}
        cx={propOptionalNumber(p, "cx")}
        cy={propOptionalNumber(p, "cy")}
        rx={propOptionalNumber(p, "rx")}
        ry={propOptionalNumber(p, "ry")}
      >
        {children}
      </ellipse>
    );
  }
  if (node.type === "SvgLine") {
    return (
      <line
        {...base}
        x1={propOptionalNumber(p, "x1")}
        y1={propOptionalNumber(p, "y1")}
        x2={propOptionalNumber(p, "x2")}
        y2={propOptionalNumber(p, "y2")}
      />
    );
  }
  if (node.type === "SvgPolyline" || node.type === "SvgPolygon") {
    const rawPts = propString(p, "points").trim();
    const pts = SAFE_POINTS_RE.test(rawPts) ? rawPts : "";
    return node.type === "SvgPolyline" ? (
      <polyline {...base} points={pts} />
    ) : (
      <polygon {...base} points={pts} />
    );
  }
  if (node.type === "SvgPath") {
    const rawD = propString(p, "d").trim();
    const d = SAFE_PATH_RE.test(rawD) ? rawD : "";
    return <path {...base} d={d} />;
  }
  return undefined;
}

function renderSvgText(
  node: UiNode,
  ctx: UiRenderContext,
  base: SVGAttributes<SVGElement>,
): ReactNode | undefined {
  const p = node.props;
  const children = renderChildren(node, ctx);
  const anchor = propString(p, "textAnchor");
  const validAnchor =
    anchor === "start" || anchor === "middle" || anchor === "end"
      ? anchor
      : undefined;
  const baseline = propString(p, "dominantBaseline");
  const validBaseline =
    baseline === "auto" ||
    baseline === "middle" ||
    baseline === "central" ||
    baseline === "hanging"
      ? baseline
      : undefined;
  const fontSize = propOptionalNumber(p, "fontSize");
  const fontWeight = propString(p, "fontWeight") || undefined;
  const fontFamily =
    propString(p, "fontFamily") === "mono" ? "var(--font-mono)" : undefined;

  if (node.type === "SvgText") {
    return (
      <text
        {...base}
        x={propOptionalNumber(p, "x")}
        y={propOptionalNumber(p, "y")}
        dx={propOptionalNumber(p, "dx")}
        dy={propOptionalNumber(p, "dy")}
        textAnchor={validAnchor}
        dominantBaseline={validBaseline}
        fontSize={fontSize}
        fontWeight={fontWeight}
        fontFamily={fontFamily}
      >
        {children}
      </text>
    );
  }
  if (node.type === "SvgTspan") {
    return (
      <tspan
        {...base}
        x={propOptionalNumber(p, "x")}
        y={propOptionalNumber(p, "y")}
        dx={propOptionalNumber(p, "dx")}
        dy={propOptionalNumber(p, "dy")}
        fontSize={fontSize}
        fontWeight={fontWeight}
      >
        {children}
      </tspan>
    );
  }
  return undefined;
}

function renderGradientNode(
  node: UiNode,
  scopedId: string | undefined,
  children: ReactNode,
): ReactNode {
  const p = node.props;
  if (node.type === "SvgLinearGradient") {
    return (
      <linearGradient
        id={scopedId}
        x1={propString(p, "x1") || undefined}
        y1={propString(p, "y1") || undefined}
        x2={propString(p, "x2") || undefined}
        y2={propString(p, "y2") || undefined}
      >
        {children}
      </linearGradient>
    );
  }
  return (
    <radialGradient
      id={scopedId}
      cx={propString(p, "cx") || undefined}
      cy={propString(p, "cy") || undefined}
      r={propString(p, "r") || undefined}
    >
      {children}
    </radialGradient>
  );
}

function renderSvgDefsNode(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  const p = node.props;
  const scope = ctx.widgetScopeId;
  const scopedId = scopeSvgId(scope, propString(p, "id"));
  const children = renderChildren(node, ctx);

  if (node.type === "SvgDefs") return <defs>{children}</defs>;
  if (node.type === "SvgClipPath") {
    return <clipPath id={scopedId}>{children}</clipPath>;
  }
  if (node.type === "SvgLinearGradient" || node.type === "SvgRadialGradient") {
    return renderGradientNode(node, scopedId, children);
  }
  if (node.type === "SvgStop") {
    const color = resolveVizColor(
      propString(p, "stopColor") || propString(p, "color") || undefined,
      scope,
    );
    return (
      <stop
        offset={propString(p, "offset") || undefined}
        stopColor={color}
        stopOpacity={propOptionalNumber(p, "stopOpacity")}
      />
    );
  }
  if (node.type === "SvgMarker") {
    const viewBoxRaw = propString(p, "viewBox").trim();
    const viewBox = SAFE_VIEWBOX_RE.test(viewBoxRaw) ? viewBoxRaw : undefined;
    return (
      <marker
        id={scopedId}
        viewBox={viewBox}
        markerWidth={propOptionalNumber(p, "markerWidth")}
        markerHeight={propOptionalNumber(p, "markerHeight")}
        refX={propOptionalNumber(p, "refX")}
        refY={propOptionalNumber(p, "refY")}
        orient={propString(p, "orient") || "auto"}
      >
        {children}
      </marker>
    );
  }
  return undefined;
}

export function renderSvgNode(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  if (!node.type.startsWith("Svg")) return undefined;

  if (node.type === "Svg") {
    const p = node.props;
    const rawVb = propString(p, "viewBox", "0 0 640 320").trim();
    const viewBox = SAFE_VIEWBOX_RE.test(rawVb) ? rawVb : "0 0 640 320";
    const ariaLabel =
      propString(p, "ariaLabel") ||
      propString(p, "aria-label") ||
      propString(p, "title") ||
      "Interactive diagram";
    return (
      <svg
        className="iris-viz-svg"
        viewBox={viewBox}
        role="img"
        aria-label={ariaLabel}
        preserveAspectRatio={
          propString(p, "preserveAspectRatio") || "xMidYMid meet"
        }
      >
        {renderChildren(node, ctx)}
      </svg>
    );
  }

  const defsNode = renderSvgDefsNode(node, ctx);
  if (defsNode !== undefined) return defsNode;

  const base = buildPresentationProps(node, ctx);
  if (node.type === "SvgG") {
    return <g {...base}>{renderChildren(node, ctx)}</g>;
  }

  return renderSvgShape(node, ctx, base) ?? renderSvgText(node, ctx, base);
}
