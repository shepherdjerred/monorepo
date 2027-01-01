import type { ToolPart } from "@shepherdjerred/iris-protocol/messages";
import { HighlightedCode } from "@shepherdjerred/iris-ui/highlight";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { z } from "zod";
import { normalizeToolDisplayName } from "#src/features/chat/format/tool-format.ts";
import { useClipboardCopy } from "#src/features/chat/inspector/copy-utils.ts";
import {
  ToolInspectorMetaBar,
  type InspectorTab,
  type ParsedToolInput,
} from "#src/features/chat/inspector/tool-inspector-meta.tsx";
import { SheetModalDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

const ToolInputObjectSchema = z.object({
  title: z.string().optional(),
  code: z.string().optional(),
  packages: z.array(z.string()).optional(),
  command: z.string().optional(),
  cwd: z.string().optional(),
});

export function parseToolInputDetails(
  toolName: string,
  input: unknown,
): ParsedToolInput {
  const lower = toolName.toLowerCase();
  const parsed = ToolInputObjectSchema.safeParse(input);
  if (parsed.success) {
    if (parsed.data.code !== undefined) {
      const isTs = lower.includes("typescript") || lower === "ts";
      return {
        code: parsed.data.code,
        language: isTs ? "ts" : "python",
        label: isTs ? "TypeScript" : "Python",
        cwd: parsed.data.cwd,
        packages: parsed.data.packages ?? [],
      };
    }
    if (parsed.data.command !== undefined) {
      return {
        code: parsed.data.command,
        language: "bash",
        label: "Bash",
        cwd: parsed.data.cwd,
        packages: [],
      };
    }
  }
  return {
    code: JSON.stringify(input, null, 2),
    language: "json",
    label: "JSON",
    cwd: undefined,
    packages: [],
  };
}

function detectOutputLanguage(text: string): string | undefined {
  const trimmed = text.trim();
  const looksJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (!looksJson || trimmed.length > 60_000) return undefined;
  try {
    z.unknown().parse(JSON.parse(trimmed));
    return "json";
  } catch {
    return undefined;
  }
}

function formatJsonOutputIfPossible(
  text: string,
  lang: string | undefined,
): string {
  if (lang !== "json") return text;
  try {
    const parsed: unknown = JSON.parse(text.trim());
    return JSON.stringify(parsed, null, 2);
  } catch {
    return text;
  }
}

function formatLineCount(count: number): string {
  return `${String(count)} ${count === 1 ? "line" : "lines"}`;
}

function countTextLines(text: string): number {
  return text === "" ? 0 : text.split("\n").length;
}

function resolveInitialInspectorTab(
  hasInput: boolean,
  hasOutput: boolean,
): InspectorTab {
  if (hasInput && hasOutput) return "both";
  return hasInput ? "input" : "output";
}

function formatOutputMeta(
  isFetching: boolean,
  formattedOutput: string,
  outputLang: string | undefined,
): string {
  if (isFetching) return "Loading full log…";
  const suffix = outputLang === "json" ? " · JSON" : "";
  return `${formatLineCount(countTextLines(formattedOutput))}${suffix}`;
}

function ToolInspectorSection({
  heading,
  meta,
  code,
  language,
  wrap,
}: {
  readonly heading: string;
  readonly meta: string;
  readonly code: string;
  readonly language?: string | undefined;
  readonly wrap: boolean;
}) {
  const { copied, copy } = useClipboardCopy(1500);
  const preClass = wrap
    ? "iris-tool-pre iris-tool-modal-pre iris-tool-wrap"
    : "iris-tool-pre iris-tool-modal-pre";
  return (
    <section className="iris-tool-modal-section">
      <div className="iris-tool-modal-sec-head">
        <div className="iris-tool-modal-sec-title">
          <strong>{heading}</strong>
          <span className="iris-message-meta">{meta}</span>
        </div>
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          onClick={() => {
            void copy(code);
          }}
        >
          {copied ? (
            <Check size={13} aria-hidden="true" />
          ) : (
            <Copy size={13} aria-hidden="true" />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <HighlightedCode
        code={code}
        language={language}
        className={preClass}
        showLineNumbers
      />
    </section>
  );
}

function ToolInspectorSections({
  uiErrorText,
  inputDetails,
  hasOutput,
  tab,
  wrap,
  outputMeta,
  formattedOutput,
  outputLang,
}: {
  readonly uiErrorText: string | undefined;
  readonly inputDetails: ParsedToolInput | null;
  readonly hasOutput: boolean;
  readonly tab: InspectorTab;
  readonly wrap: boolean;
  readonly outputMeta: string;
  readonly formattedOutput: string;
  readonly outputLang: string | undefined;
}) {
  const showInput = inputDetails !== null && tab !== "output";
  const showOutput = hasOutput && tab !== "input";
  return (
    <>
      {uiErrorText === undefined ? null : (
        <p className="iris-error-banner" style={{ margin: 0 }}>
          {uiErrorText}
        </p>
      )}
      {showInput ? (
        <ToolInspectorSection
          heading={`Input (${inputDetails.label})`}
          meta={formatLineCount(countTextLines(inputDetails.code))}
          code={inputDetails.code}
          language={inputDetails.language}
          wrap={wrap}
        />
      ) : null}
      {showOutput ? (
        <ToolInspectorSection
          heading="Output"
          meta={outputMeta}
          code={formattedOutput}
          language={outputLang}
          wrap={wrap}
        />
      ) : null}
    </>
  );
}

export function ToolInspectorDialog({
  open,
  sessionId,
  part,
  outputPreview,
  onClose,
}: {
  readonly open: boolean;
  readonly sessionId: string;
  readonly part: ToolPart;
  readonly outputPreview: string;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const trpc = useTRPC();
  const [wrap, setWrap] = useState(true);
  const inputDetails = useMemo(
    () =>
      part.input === undefined
        ? null
        : parseToolInputDetails(part.toolName, part.input),
    [part.input, part.toolName],
  );
  const hasBlobRef = part.outputBlobRef !== undefined;
  const fullBlobQuery = useQuery({
    ...trpc.sessions.outputBlob.queryOptions({
      sessionId,
      blobRef: part.outputBlobRef ?? "",
    }),
    enabled: open && hasBlobRef,
    staleTime: 60_000,
  });

  const resolvedOutput = fullBlobQuery.data?.content ?? outputPreview;
  const hasInput = inputDetails !== null;
  const hasOutput = resolvedOutput !== "" || hasBlobRef;
  const [tab, setTab] = useState<InspectorTab>(() =>
    resolveInitialInspectorTab(hasInput, hasOutput),
  );

  const outputLang = useMemo(
    () => detectOutputLanguage(resolvedOutput),
    [resolvedOutput],
  );
  const formattedOutput = useMemo(
    () => formatJsonOutputIfPossible(resolvedOutput, outputLang),
    [resolvedOutput, outputLang],
  );

  const title = normalizeToolDisplayName(part.summary ?? part.toolName);
  const outputMeta = formatOutputMeta(
    fullBlobQuery.isFetching,
    formattedOutput,
    outputLang,
  );

  return (
    <SheetModalDialog
      open={open}
      title={title}
      titleId={titleId}
      closeLabel="Close tool inspector"
      className="iris-sheet-modal iris-tool-inspector-dialog"
      onClose={onClose}
    >
      <ToolInspectorMetaBar
        part={part}
        inputDetails={inputDetails}
        showTabs={hasInput && hasOutput}
        tab={tab}
        wrap={wrap}
        onSelectTab={setTab}
        onToggleWrap={() => {
          setWrap((w) => !w);
        }}
      />

      <ToolInspectorSections
        uiErrorText={part.uiErrorText}
        inputDetails={inputDetails}
        hasOutput={hasOutput}
        tab={tab}
        wrap={wrap}
        outputMeta={outputMeta}
        formattedOutput={formattedOutput}
        outputLang={outputLang}
      />
    </SheetModalDialog>
  );
}
