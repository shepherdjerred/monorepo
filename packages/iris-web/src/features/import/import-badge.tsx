import type { ExternalChatSource } from "@shepherdjerred/iris-protocol/sessions";

export function formatExternalSourceLabel(source: ExternalChatSource): string {
  switch (source) {
    case "chatgpt":
      return "ChatGPT";
    case "claude":
      return "Claude";
    case "gemini":
      return "Gemini";
  }
}

export function ImportedSourceBadge({
  source,
}: {
  readonly source: ExternalChatSource | undefined;
}) {
  if (source === undefined) return null;
  const label = formatExternalSourceLabel(source);
  return (
    <span
      className="iris-import-source-badge"
      data-source={source}
      title={`Imported from ${label}`}
    >
      <span className="visually-hidden">Imported from </span>
      {label}
    </span>
  );
}
