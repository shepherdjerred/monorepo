import { CodeBlock } from "@shepherdjerred/console-ui";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";

export type JsonEditorProps = {
  /** The text shown. Changing it from outside replaces the editor's text. */
  readonly value: string;
  readonly onChange: (text: string) => void;
  /** JSON Schema the text is validated against, as squiggles and hovers. */
  readonly schema: Record<string, unknown>;
  /** Unique per edited flag, e.g. `scout/prod/key`; names the Monaco model. */
  readonly modelPath: string;
  readonly label: string;
  /** Id of the element listing the draft's issues. */
  readonly describedBy?: string | undefined;
  readonly invalid: boolean;
};

export type DiffViewProps = {
  readonly original: string;
  readonly modified: string;
  /** Names both sides, e.g. `{ original: "Stored", modified: "Draft" }`. */
  readonly labels: { readonly original: string; readonly modified: string };
};

// Monaco is several hundred kilobytes; these chunks load the first time an
// editor or diff is shown, never for the flag table.
export const JsonEditor = queryComponent(
  "flags:json-editor",
  () => import("./monaco/json-editor.tsx"),
  (props) => <Loading text={props.value} />,
);
export const DiffView = queryComponent(
  "flags:diff-view",
  () => import("./monaco/diff-view.tsx"),
  (props) => <Loading text={props.modified} />,
);

/** The text, unstyled by Monaco, while the editor chunk loads. */
function Loading({ text }: { text: string }) {
  return (
    <div aria-busy="true">
      <CodeBlock code={text} label="Loading editor" wrap />
    </div>
  );
}
