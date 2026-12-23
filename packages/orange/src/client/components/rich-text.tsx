import type { ReactNode } from "react";
import type {
  RichTextBlock,
  RichTextInline,
} from "@shepherdjerred/orange/shared/types.ts";

function renderInline(
  nodes: readonly RichTextInline[],
  prefix: string,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${prefix}-${String(index)}`;
    switch (node.type) {
      case "text":
        return <span key={key}>{node.value}</span>;
      case "br":
        return <br key={key} />;
      case "code":
        return <code key={key}>{node.value}</code>;
      case "italic":
        return <em key={key}>{renderInline(node.children, key)}</em>;
      case "bold":
        return <strong key={key}>{renderInline(node.children, key)}</strong>;
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            rel="noopener noreferrer"
            target="_blank"
          >
            {node.label}
          </a>
        );
      default:
        return null;
    }
  });
}

export function RichText(props: {
  readonly blocks: readonly RichTextBlock[];
  readonly className?: string;
}) {
  if (props.blocks.length === 0) return null;
  return (
    <div
      className={
        props.className === undefined
          ? "hn-richtext"
          : `hn-richtext ${props.className}`
      }
    >
      {props.blocks.map((block, index) => {
        const key = `b-${String(index)}`;
        if (block.type === "pre") {
          return (
            <pre key={key}>
              <code>{block.value}</code>
            </pre>
          );
        }
        return <p key={key}>{renderInline(block.children, key)}</p>;
      })}
    </div>
  );
}
