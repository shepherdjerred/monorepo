import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import { render as renderKatex } from "katex";
import { useCallback, type ReactNode } from "react";
import { propBoolean, propString } from "#src/react/node-props.ts";

/**
 * Renders LaTeX formulas inside Tier 1 `iris-ui` widgets using KaTeX's direct
 * DOM renderer (`katex.render`) with `trust: false` and `throwOnError: false`.
 */
export function MathWidget({ node }: { readonly node: UiNode }): ReactNode {
  const tex =
    propString(node.props, "tex") ||
    propString(node.props, "formula") ||
    propString(node.props, "value");
  const displayMode = propBoolean(node.props, "display", false);

  const hostRef = useCallback(
    (host: HTMLSpanElement | null) => {
      if (host === null) return;
      if (tex.trim() === "") {
        host.textContent = "";
        return;
      }
      renderKatex(tex, host, {
        displayMode,
        throwOnError: false,
        strict: false,
        trust: false,
      });
      return () => {
        host.textContent = "";
      };
    },
    [tex, displayMode],
  );

  return (
    <span
      ref={hostRef}
      className={
        displayMode
          ? "iris-ui-math iris-ui-math-display"
          : "iris-ui-math iris-ui-math-inline"
      }
    />
  );
}
