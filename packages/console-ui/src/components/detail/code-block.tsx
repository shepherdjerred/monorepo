export type CodeBlockProps = {
  readonly code: string;
  /** Accessible name of the scrollable region, e.g. "Alert rule YAML". */
  readonly label: string;
  readonly lineNumbers?: boolean;
  /** The number of the first line, for an excerpt of a longer file (1). */
  readonly firstLine?: number;
  /** 1-based line of `code` to highlight, e.g. the failing line. */
  readonly activeLine?: number;
  /** Wrap long lines instead of scrolling sideways. */
  readonly wrap?: boolean;
};

/**
 * Mono text in a focusable, scrollable region (keyboard users can scroll
 * it), with optional line numbers and one highlighted line.
 */
export function CodeBlock({
  code,
  label,
  lineNumbers = false,
  firstLine = 1,
  activeLine,
  wrap = false,
}: CodeBlockProps): React.JSX.Element {
  const lines = code
    .replace(/\n$/, "")
    .split("\n")
    .map((text, offset) => ({
      lineNumber: offset + 1,
      displayNumber: firstLine + offset,
      text,
    }));
  return (
    <div
      className="ui-code"
      role="region"
      aria-label={label}
      tabIndex={0}
      data-wrap={wrap ? "" : undefined}
      data-numbers={lineNumbers ? "" : undefined}
    >
      <pre
        style={
          firstLine === 1
            ? undefined
            : { counterReset: `ui-line ${String(firstLine - 1)}` }
        }
      >
        <code>
          {lines.map((line) => (
            <span
              key={line.displayNumber}
              className="ui-code-line"
              data-active={activeLine === line.lineNumber ? "" : undefined}
              aria-current={
                activeLine === line.lineNumber ? "location" : undefined
              }
            >
              {line.text}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
