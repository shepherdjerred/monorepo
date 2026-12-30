import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { Loaded, type LoadedErrors } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { UseQueryResult } from "@tanstack/react-query";
import { Check, Copy, File, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatScratchBytes,
  isMarkdownScratchFile,
  type ScratchFileDocument,
  type ScratchFileSummary,
} from "#src/features/workbench/scratch-files-helpers.ts";
import { announceStatus } from "#src/sync/announcer.ts";

function useSafeCopy() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(async (text: string) => {
    if (text === "") return;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
      announceStatus("Copied");
    } catch {
      setState("failed");
      announceStatus("Copy failed");
    }
    timerRef.current = setTimeout(() => {
      setState("idle");
    }, 1800);
  }, []);

  return { state, copy };
}

export function ScratchErrorState(p: {
  readonly errors: LoadedErrors;
  readonly onRetry: () => void;
}) {
  return (
    <div className="iris-wb-empty">
      <p className="iris-error-banner" role="alert">
        {Loaded.messageOf(p.errors[0].error)}
      </p>
      <button
        type="button"
        className="iris-btn iris-btn-sm"
        onClick={p.onRetry}
      >
        <RotateCw size={13} aria-hidden="true" /> Retry
      </button>
    </div>
  );
}

function ScratchBinaryNotice(p: { readonly sizeBytes: number }) {
  return (
    <div className="iris-wb-empty iris-scratch-binary">
      <File size={24} aria-hidden="true" />
      <p>Binary file · {formatScratchBytes(p.sizeBytes)}</p>
    </div>
  );
}

function ScratchDocBody(p: {
  readonly sessionId: string;
  readonly doc: ScratchFileDocument;
  readonly staleNotice: boolean;
}) {
  const { doc } = p;
  const { state: copyState, copy } = useSafeCopy();
  const copyLabel =
    copyState === "copied"
      ? "Copied"
      : copyState === "failed"
        ? "Copy failed"
        : "Copy";

  return (
    <div className="iris-scratch-preview">
      {p.staleNotice ? (
        <div className="iris-status-banner">
          Showing cached file content; refresh failed.
        </div>
      ) : null}
      <div className="iris-wb-path-row">
        <code className="iris-inline-code iris-scratch-preview-path">
          {doc.relativePath}
        </code>
        <div className="iris-wb-path-actions">
          <span className="iris-pill">{formatScratchBytes(doc.sizeBytes)}</span>
          {doc.isBinary ? null : (
            <button
              type="button"
              className="iris-btn iris-btn-sm"
              data-copied={copyState === "copied" ? "" : undefined}
              data-failed={copyState === "failed" ? "" : undefined}
              onClick={() => {
                void copy(doc.content);
              }}
            >
              {copyState === "copied" ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              {copyLabel}
            </button>
          )}
        </div>
      </div>
      {doc.truncated ? (
        <div className="iris-status-banner">
          Showing preview — file truncated ({formatScratchBytes(doc.sizeBytes)}{" "}
          total).
        </div>
      ) : null}
      {doc.isBinary ? (
        <ScratchBinaryNotice sizeBytes={doc.sizeBytes} />
      ) : isMarkdownScratchFile(doc.relativePath) ? (
        <div className="iris-scratch-md">
          <SafeMarkdown
            content={doc.content}
            keyPrefix={`scratch-${p.sessionId}-${doc.relativePath}`}
          />
        </div>
      ) : (
        <pre className="iris-tool-pre iris-scratch-pre" tabIndex={0}>
          <code>{doc.content}</code>
        </pre>
      )}
    </div>
  );
}

export function ScratchPreviewPane(p: {
  readonly sessionId: string;
  readonly entry: ScratchFileSummary;
  readonly readQuery: UseQueryResult<ScratchFileDocument, unknown>;
}) {
  if (p.entry.isBinary) {
    return (
      <div className="iris-scratch-preview">
        <div className="iris-wb-path-row">
          <code className="iris-inline-code iris-scratch-preview-path">
            {p.entry.relativePath}
          </code>
          <span className="iris-pill">
            {formatScratchBytes(p.entry.sizeBytes)}
          </span>
        </div>
        <ScratchBinaryNotice sizeBytes={p.entry.sizeBytes} />
      </div>
    );
  }
  return (
    <LoadingBlock
      values={{ doc: Loaded.fromQuery(p.readQuery) }}
      fallback={
        <div className="iris-wb-empty">
          <p className="iris-message-meta">Loading {p.entry.relativePath}…</p>
        </div>
      }
      renderError={(errors) => (
        <ScratchErrorState
          errors={errors}
          onRetry={() => {
            void p.readQuery.refetch();
          }}
        />
      )}
    >
      {({ doc }, meta) => (
        <ScratchDocBody
          key={doc.relativePath}
          sessionId={p.sessionId}
          doc={doc}
          staleNotice={meta.errors.length > 0}
        />
      )}
    </LoadingBlock>
  );
}
