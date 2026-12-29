import { createElement, useContext, type ComponentType } from "react";
import type { ExtraProps } from "react-markdown";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { State } from "@shepherdjerred/console-ui";
import { noop } from "#client/lib/noop.ts";
import { MarkdownRenderContext } from "./render-context.ts";
import { workbookReference } from "./remark-workbook.ts";

async function loadWorkbookEmbed() {
  const module = await import("#client/viewers/workbook/workbook-viewer.tsx");
  return { default: module.WorkbookEmbed };
}

const WorkbookEmbed = queryComponent(
  "artifacts:workbook-embed",
  loadWorkbookEmbed,
  () => <State kind="loading">Opening workbook…</State>,
);

type MarkdownDivProps = React.ComponentPropsWithoutRef<"div"> & ExtraProps;

export function withWorkbookEmbed(fallback: ComponentType<MarkdownDivProps>) {
  return function MarkdownWorkbookDiv(
    props: MarkdownDivProps,
  ): React.JSX.Element {
    const { enableWorkbookEditing } = useContext(MarkdownRenderContext);
    const artifact: unknown = Reflect.get(props, "data-workbook-artifact");
    if (Reflect.get(props, "data-workbook-error") === "true") {
      return <State kind="error">This workbook reference is invalid.</State>;
    }
    if (artifact === undefined) return createElement(fallback, props);
    const sheet: unknown = Reflect.get(props, "data-workbook-sheet");
    const range: unknown = Reflect.get(props, "data-workbook-range");
    const revision: unknown = Reflect.get(props, "data-workbook-revision");
    const reference = workbookReference({ artifact, sheet, range, revision });
    return (
      <div data-workbook-embed="true">
        {reference === null ? (
          <State kind="error">This workbook reference is invalid.</State>
        ) : (
          <WorkbookEmbed
            reference={reference}
            label={props.children}
            interactive={enableWorkbookEditing === true}
            onViewChange={noop}
          />
        )}
      </div>
    );
  };
}
