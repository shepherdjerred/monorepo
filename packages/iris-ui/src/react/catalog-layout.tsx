import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import { Maximize2 } from "lucide-react";
import {
  Fragment,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { DiagramLightbox } from "#src/markdown/diagram-lightbox.tsx";
import {
  propBoolean,
  propNumber,
  propRecordArray,
  propString,
  renderChildren,
  type UiRenderContext,
} from "#src/react/node-props.ts";
import { resolveVizColor } from "#src/react/viz-colors.ts";

const GAP_SCALE: Readonly<Record<string, string>> = {
  none: "0",
  xs: "0.25rem",
  sm: "0.45rem",
  md: "0.75rem",
  lg: "1.15rem",
};

const PADDING_SCALE: Readonly<Record<string, string>> = {
  none: "0",
  sm: "0.55rem",
  md: "0.9rem",
  lg: "1.25rem",
};

const ALIGN_MAP: Readonly<Record<string, CSSProperties["alignItems"]>> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  stretch: "stretch",
  baseline: "baseline",
};

const JUSTIFY_MAP: Readonly<Record<string, CSSProperties["justifyContent"]>> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  between: "space-between",
  around: "space-around",
};

function buildContainerStyle(props: Record<string, unknown>): CSSProperties {
  const style: CSSProperties = {};
  const gap = GAP_SCALE[propString(props, "gap")];
  if (gap !== undefined) style.gap = gap;
  const padding = PADDING_SCALE[propString(props, "padding")];
  if (padding !== undefined) style.padding = padding;
  const align = ALIGN_MAP[propString(props, "align")];
  if (align !== undefined) style.alignItems = align;
  const justify = JUSTIFY_MAP[propString(props, "justify")];
  if (justify !== undefined) style.justifyContent = justify;
  if (props["wrap"] === false) style.flexWrap = "nowrap";
  return style;
}

function renderHeading(node: UiNode, ctx: UiRenderContext): ReactNode {
  const level = Math.min(6, Math.max(2, propNumber(node.props, "level", 3)));
  const content = renderChildren(node, ctx) ?? propString(node.props, "text");
  if (level === 2) return <h2 className="iris-ui-heading">{content}</h2>;
  if (level === 3) return <h3 className="iris-ui-heading">{content}</h3>;
  if (level === 4) return <h4 className="iris-ui-heading">{content}</h4>;
  return <h5 className="iris-ui-heading">{content}</h5>;
}

function renderCardNode(node: UiNode, ctx: UiRenderContext): ReactNode {
  const title = propString(node.props, "title");
  const subtitle = propString(node.props, "subtitle");
  const frameless = propBoolean(node.props, "frameless", false);
  return (
    <section
      className={
        frameless ? "iris-ui-card iris-ui-card-frameless" : "iris-ui-card"
      }
    >
      {title === "" ? null : (
        <header className="iris-ui-card-header">
          <h3 className="iris-ui-card-title">{title}</h3>
          {subtitle === "" ? null : (
            <p className="iris-ui-card-subtitle">{subtitle}</p>
          )}
        </header>
      )}
      <div className="iris-ui-card-body">{renderChildren(node, ctx)}</div>
    </section>
  );
}

function containsSvgNode(node: UiNode): boolean {
  if (node.type === "Svg") return true;
  if (node.children === undefined) return false;
  return node.children.some(
    (child) => typeof child !== "string" && containsSvgNode(child),
  );
}

function StageFigure({
  node,
  ctx,
}: {
  readonly node: UiNode;
  readonly ctx: UiRenderContext;
}): ReactNode {
  const title = propString(node.props, "title");
  const subtitle = propString(node.props, "subtitle");
  const caption = propString(node.props, "caption");
  const tone = propString(node.props, "tone", "subtle");
  const hasSvg = containsSvgNode(node);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [zoomMarkup, setZoomMarkup] = useState<string | null>(null);

  return (
    <figure className={`iris-ui-stage iris-ui-stage-${tone}`}>
      {title === "" && subtitle === "" && !hasSvg ? null : (
        <header className="iris-ui-stage-header iris-ui-stage-header-row">
          <div>
            {title === "" ? null : (
              <h3 className="iris-ui-stage-title">{title}</h3>
            )}
            {subtitle === "" ? null : (
              <p className="iris-ui-stage-subtitle">{subtitle}</p>
            )}
          </div>
          {hasSvg ? (
            <button
              type="button"
              className="iris-table-action-btn"
              aria-label="Zoom and pan diagram"
              data-iris-tooltip="Zoom & pan diagram"
              onClick={() => {
                const svg = bodyRef.current?.querySelector("svg");
                if (svg !== null && svg !== undefined) {
                  setZoomMarkup(svg.outerHTML);
                }
              }}
            >
              <Maximize2 size={13} aria-hidden="true" />
              <span>Zoom</span>
            </button>
          ) : null}
        </header>
      )}
      <div ref={bodyRef} className="iris-ui-stage-body">
        {renderChildren(node, ctx)}
      </div>
      {caption === "" ? null : (
        <figcaption className="iris-ui-stage-caption">{caption}</figcaption>
      )}
      <DiagramLightbox
        payload={
          zoomMarkup === null
            ? null
            : { kind: "svg", markup: zoomMarkup, title: title || "Diagram" }
        }
        onClose={() => {
          setZoomMarkup(null);
        }}
      />
    </figure>
  );
}

function renderStageNode(node: UiNode, ctx: UiRenderContext): ReactNode {
  return <StageFigure node={node} ctx={ctx} />;
}

function renderLegendNode(node: UiNode): ReactNode {
  const items = propRecordArray(node.props, "items");
  if (items.length === 0) return null;
  return (
    <ul className="iris-ui-legend" role="list">
      {items.map((item, idx) => {
        const label = propString(item, "label");
        const color =
          resolveVizColor(propString(item, "color")) ?? "var(--accent)";
        const shape = propString(item, "shape", "dot");
        const symbol = propString(item, "symbol");
        const isLine = shape === "line" || shape === "dash";
        return (
          <li key={`${label}-${String(idx)}`} className="iris-ui-legend-item">
            <span
              className={`iris-ui-legend-swatch iris-ui-legend-${shape}`}
              style={{
                backgroundColor: isLine ? "transparent" : color,
                borderColor: color,
                color,
              }}
              aria-hidden="true"
            >
              {symbol}
            </span>
            <span>{label}</span>
          </li>
        );
      })}
    </ul>
  );
}

function renderDisplayNode(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  if (node.type === "Text") {
    const tone = propString(node.props, "tone", "default");
    return (
      <p className={`iris-ui-text iris-ui-tone-${tone}`}>
        {renderChildren(node, ctx) ?? propString(node.props, "value")}
      </p>
    );
  }
  if (node.type === "Badge") {
    const tone = propString(node.props, "tone", "neutral");
    return (
      <span className={`iris-ui-badge iris-ui-badge-${tone}`}>
        {renderChildren(node, ctx) ?? propString(node.props, "label")}
      </span>
    );
  }
  if (node.type === "Metric") {
    const label = propString(node.props, "label");
    const value = propString(node.props, "value");
    const delta = propString(node.props, "delta");
    return (
      <div className="iris-ui-metric">
        <span className="iris-ui-metric-label">{label}</span>
        <strong className="iris-ui-metric-value">{value}</strong>
        {delta === "" ? null : (
          <span className="iris-ui-metric-delta">{delta}</span>
        )}
      </div>
    );
  }
  if (node.type === "Callout") {
    const tone = propString(node.props, "tone", "info");
    const title = propString(node.props, "title");
    return (
      <div className={`iris-ui-callout iris-ui-callout-${tone}`}>
        {title === "" ? null : (
          <strong className="iris-ui-callout-title">{title}</strong>
        )}
        <div>{renderChildren(node, ctx)}</div>
      </div>
    );
  }
  if (node.type === "Legend") return renderLegendNode(node);
  return undefined;
}

export function renderLayoutNode(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  if (node.type === "Fragment") {
    return <Fragment>{renderChildren(node, ctx)}</Fragment>;
  }
  if (node.type === "Box") {
    const tone = propString(node.props, "tone", "plain");
    return (
      <div
        className={`iris-ui-box iris-ui-box-${tone}`}
        style={buildContainerStyle(node.props)}
      >
        {renderChildren(node, ctx)}
      </div>
    );
  }
  if (node.type === "Stack") {
    return (
      <div className="iris-ui-stack" style={buildContainerStyle(node.props)}>
        {renderChildren(node, ctx)}
      </div>
    );
  }
  if (node.type === "Row") {
    return (
      <div className="iris-ui-row" style={buildContainerStyle(node.props)}>
        {renderChildren(node, ctx)}
      </div>
    );
  }
  if (node.type === "Grid") {
    const cols = Math.min(4, Math.max(1, propNumber(node.props, "columns", 2)));
    return (
      <div
        className="iris-ui-grid"
        style={{
          ...buildContainerStyle(node.props),
          gridTemplateColumns: `repeat(auto-fit, minmax(${cols >= 3 ? "10.5rem" : "13.5rem"}, 1fr))`,
        }}
      >
        {renderChildren(node, ctx)}
      </div>
    );
  }
  if (node.type === "Card") return renderCardNode(node, ctx);
  if (node.type === "Stage") return renderStageNode(node, ctx);
  if (node.type === "Divider") return <hr className="iris-ui-divider" />;
  if (node.type === "Heading") return renderHeading(node, ctx);
  return renderDisplayNode(node, ctx);
}
