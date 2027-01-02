import {
  MentionTextarea,
  fetchHubFederatedSearch,
  type EntityOption,
} from "@shepherdjerred/console-client";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import {
  findEntityRefs,
  parseEntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { z } from "zod";
import { currentActor } from "#client/data/identity.ts";
import { requestIdHeader } from "#client/live/request-ids.ts";

const MarkdownRenderer = queryComponent(
  "tracker:markdown",
  async () => {
    const module = await import("./markdown-renderer.tsx");
    return { default: module.MarkdownRenderer };
  },
  ({ body }) => <p className="markdown-source">{body}</p>,
);

/** Rendered markdown; the source text stands in while the renderer loads. */
export function Markdown({ body }: { body: string }) {
  return (
    <div className="markdown">
      <MarkdownRenderer body={body} />
    </div>
  );
}

const tabs = [
  { name: "write", other: "preview", label: "Write", preview: false },
  { name: "preview", other: "write", label: "Preview", preview: true },
] as const;
const UploadedSchema = z.object({
  id: z.string(),
  url: z.string(),
  filename: z.string(),
  contentType: z.string(),
});

async function uploadAttachment(file: File) {
  const form = new FormData();
  form.set("file", file);
  const encoded = new TextEncoder().encode(JSON.stringify(currentActor()));
  const response = await fetch("/api/attachments", {
    method: "POST",
    headers: {
      "X-Tracker-Actor": btoa(String.fromCodePoint(...encoded)),
      ...requestIdHeader(),
    },
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok)
    throw new Error(`Upload failed (${String(response.status)})`);
  return UploadedSchema.parse(await response.json());
}

async function searchMentionEntities(
  query: string,
  signal: AbortSignal,
): Promise<readonly EntityOption[]> {
  try {
    const response = await fetchHubFederatedSearch(query, { signal });
    const options: EntityOption[] = [];
    const seen = new Set<string>();
    for (const item of response.results) {
      const ref =
        parseEntityRef(item.id) ?? findEntityRefs(item.label)[0]?.ref ?? null;
      if (ref === null || seen.has(ref.id)) continue;
      seen.add(ref.id);
      const detail = item.detail ?? item.category;
      options.push({
        id: ref.id,
        title: item.label,
        ...(detail === "" ? {} : { detail }),
      });
    }
    return options;
  } catch {
    return [];
  }
}

export function MarkdownEditor({
  value,
  onChange,
  onAttachments,
  placeholder,
  label,
  id,
  required = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onAttachments: (ids: string[]) => void;
  placeholder: string;
  /** The accessible name of the text area. */
  label: string;
  id?: string;
  required?: boolean;
}) {
  const base = useId();
  const [preview, setPreview] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(value);
  latest.current = value;
  const upload = useMutation({
    scope: { id: base },
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const uploaded = await uploadAttachment(file);
        const markdown = `${uploaded.contentType.startsWith("image/") ? "!" : ""}[${uploaded.filename.replaceAll(/[[\]\\]/gu, "_")}](${uploaded.url})`;
        const start = text.current?.selectionStart ?? latest.current.length;
        const end = text.current?.selectionEnd ?? start;
        const next = `${latest.current.slice(0, start)}\n${markdown}\n${latest.current.slice(end)}`;
        latest.current = next;
        onChange(next);
        onAttachments([uploaded.id]);
      }
    },
  });
  return (
    <div className="editor">
      <div className="editor-toolbar">
        <div role="tablist" aria-label="Editor mode">
          {tabs.map((tab) => (
            <button
              key={tab.name}
              type="button"
              role="tab"
              id={`${base}-${tab.name}`}
              aria-selected={preview === tab.preview}
              aria-controls={`${base}-panel`}
              tabIndex={preview === tab.preview ? 0 : -1}
              onClick={() => {
                setPreview(tab.preview);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  setPreview(!tab.preview);
                  document
                    .querySelector<HTMLElement>(
                      `#${CSS.escape(`${base}-${tab.other}`)}`,
                    )
                    ?.focus();
                }
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button
          type="button"
          disabled={upload.isPending}
          onClick={() => input.current?.click()}
        >
          <Paperclip size={14} />
          {upload.isPending ? "Uploading…" : "Attach"}
        </button>
      </div>
      <div
        role="tabpanel"
        id={`${base}-panel`}
        aria-labelledby={`${base}-${preview ? "preview" : "write"}`}
      >
        {preview ? (
          <Markdown body={value || "Nothing to preview yet."} />
        ) : (
          <MentionTextarea
            ref={text}
            id={id}
            required={required}
            value={value}
            placeholder={placeholder}
            aria-label={label}
            onValueChange={onChange}
            search={searchMentionEntities}
            onPaste={(e) => {
              const files = [...e.clipboardData.files];
              if (files.length > 0) {
                e.preventDefault();
                upload.mutate(files);
              }
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
              }
            }}
            onDrop={(e) => {
              if (e.dataTransfer.files.length > 0) {
                e.preventDefault();
                upload.mutate([...e.dataTransfer.files]);
              }
            }}
          />
        )}
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          upload.mutate([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      {upload.error !== null && (
        <p className="error" role="alert">
          {upload.error.message}
        </p>
      )}
      <div className="editor-hint">
        Markdown supported · paste or drop files
      </div>
    </div>
  );
}
