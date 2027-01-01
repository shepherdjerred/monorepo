import {
  Loaded,
  type LoadedErrors,
  type QueryData,
  type QueryLike,
} from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Save, Undo2 } from "lucide-react";
import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  BRAIN_DOC_DESCRIPTIONS,
  formatBrainDocBytes,
  type BrainDocName,
} from "#src/features/brain/frontmatter.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { pushToast } from "#src/sync/toast-store.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import { runSyncViewTransition } from "#src/sync/view-transitions.ts";

export type BrainDoc = {
  readonly name: BrainDocName;
  readonly content: string;
  readonly bytes: number;
  readonly updatedAt: string | null;
  readonly hasBackup: boolean;
  readonly backupUpdatedAt: string | null;
};
type SaveDocInput = { readonly name: BrainDocName; readonly content: string };

const TAB_SWITCH_VT = { types: ["tab-switch"] } as const;
const DATE_FMT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
export const formatBrainTimestamp = (iso: string | null): string =>
  iso === null || iso === "" ? "Never" : DATE_FMT.format(new Date(iso));
const renderBrainError = (errs: LoadedErrors) => (
  <div className="iris-error-banner" role="alert">
    {Loaded.messageOf(errs[0].error)}
  </div>
);
const makeDocErr =
  (verb: string) =>
  (error: unknown, target: BrainDocName | SaveDocInput): void => {
    const n = typeof target === "string" ? target : target.name;
    pushToast({
      message: `Could not ${verb} ${n}: ${Loaded.messageOf(error)}`,
      tone: "danger",
    });
  };

export function BrainQuery<Q extends QueryLike>(p: {
  readonly query: Q;
  readonly staleLabel: string;
  readonly children: (data: QueryData<Q>) => ReactNode;
}) {
  return (
    <LoadingBlock
      values={{ data: Loaded.fromQuery(p.query) }}
      fallback={<p className="iris-message-meta">Loading…</p>}
      renderError={renderBrainError}
    >
      {({ data }, meta) => (
        <>
          {meta.errors.length > 0 ? (
            <div className="iris-status-banner">{`Showing cached ${p.staleLabel}; refresh failed.`}</div>
          ) : null}
          {p.children(data)}
        </>
      )}
    </LoadingBlock>
  );
}

export function BrainEmpty(p: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly body: string;
}) {
  return (
    <div className="iris-wb-empty iris-surface-empty">
      {p.icon}
      <h3>{p.title}</h3>
      <p>{p.body}</p>
    </div>
  );
}

export function BrainTabList<T extends string>(p: {
  readonly uid: string;
  readonly label: string;
  readonly tabs: readonly {
    readonly id: T;
    readonly label: string;
    readonly shortLabel?: string;
    readonly icon: ReactNode;
  }[];
  readonly active: T;
  readonly onSelect: (id: T) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const pick = (idx: number, focus: boolean) => {
    const t = p.tabs[idx];
    if (t === undefined) return;
    p.onSelect(t.id);
    if (focus) refs.current[idx]?.focus();
    refs.current[idx]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const n = p.tabs.length;
    const k = e.key;
    const step = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? n - 1 : 0;
    const next =
      step > 0 ? (idx + step) % n : k === "Home" ? 0 : k === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    pick(next, true);
  };
  return (
    <div role="tablist" aria-label={p.label} className="iris-surface-tablist">
      {p.tabs.map((t, idx) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[idx] = el;
          }}
          type="button"
          role="tab"
          id={`${p.uid}-tab-${t.id}`}
          aria-selected={p.active === t.id}
          tabIndex={p.active === t.id ? 0 : -1}
          className="iris-surface-tab"
          onClick={() => {
            pick(idx, false);
          }}
          onKeyDown={(e) => {
            onKey(e, idx);
          }}
        >
          {t.icon}{" "}
          {t.shortLabel === undefined ? (
            t.label
          ) : (
            <>
              <span className="iris-tab-label-full">{t.label}</span>
              <span className="iris-tab-label-short">{t.shortLabel}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

function DocSelectorList(p: {
  readonly docs: readonly BrainDoc[];
  readonly selectedName: BrainDocName;
  readonly drafts: ReadonlyMap<BrainDocName, string>;
  readonly onSelect: (name: BrainDocName) => void;
}) {
  return (
    <ul className="iris-brain-list iris-brain-doc-list" role="list">
      {p.docs.map((doc) => {
        const dirty = (p.drafts.get(doc.name) ?? doc.content) !== doc.content;
        return (
          <li key={doc.name}>
            <button
              type="button"
              className="iris-brain-nav"
              aria-current={doc.name === p.selectedName ? "true" : undefined}
              onClick={() => {
                p.onSelect(doc.name);
              }}
            >
              <span className="iris-lib-head-row">
                <span className="iris-brain-nav-title iris-brain-mono">
                  {doc.name}
                </span>
                <span
                  className={dirty ? "iris-pill iris-pill-warn" : "iris-pill"}
                >
                  {dirty ? "Unsaved" : formatBrainDocBytes(doc.bytes)}
                </span>
              </span>
              <span className="iris-brain-nav-desc">
                {BRAIN_DOC_DESCRIPTIONS[doc.name]}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function DocEditorToolbar(p: {
  readonly doc: BrainDoc;
  readonly ids: readonly [string, string];
  readonly dirty: boolean;
  readonly pending: "save" | "restore" | null;
  readonly onAction: (action: "save" | "discard" | "restore") => void;
}) {
  const { doc } = p;
  const busy = p.pending !== null;
  const act = (a: "save" | "discard" | "restore") => () => {
    p.onAction(a);
  };
  const backupTitle =
    doc.backupUpdatedAt === null
      ? "Restore .last_good backup"
      : `Restore .last_good from ${formatBrainTimestamp(doc.backupUpdatedAt)}`;
  return (
    <div className="iris-brain-pane-bar">
      <div className="iris-brain-editor-head">
        <div className="iris-surface-chips">
          <label htmlFor={p.ids[0]} className="iris-lib-title iris-brain-mono">
            {doc.name}
          </label>
          <span className={p.dirty ? "iris-pill iris-pill-warn" : "iris-pill"}>
            {p.dirty
              ? "Unsaved"
              : `Updated ${formatBrainTimestamp(doc.updatedAt)}`}
          </span>
        </div>
        <div id={p.ids[1]} className="iris-message-meta">
          {BRAIN_DOC_DESCRIPTIONS[doc.name]}
        </div>
      </div>
      <div className="iris-surface-chips iris-brain-editor-actions">
        {p.dirty && (
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            disabled={busy}
            onClick={act("discard")}
          >
            <Undo2 size={13} aria-hidden="true" /> Discard
          </button>
        )}
        {doc.hasBackup && (
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            data-iris-tooltip={backupTitle}
            disabled={busy}
            onClick={act("restore")}
          >
            <RotateCcw size={13} aria-hidden="true" />{" "}
            {p.pending === "restore" ? "Restoring…" : "Restore previous"}
          </button>
        )}
        <button
          type="button"
          className="iris-btn iris-btn-primary iris-btn-sm"
          disabled={!p.dirty || busy}
          onClick={act("save")}
        >
          <Save size={13} aria-hidden="true" />{" "}
          {p.pending === "save" ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

function BrainDocEditorWorkspace(p: { readonly docs: readonly BrainDoc[] }) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const qc = useQueryClient();
  const editorId = useId();
  const descId = useId();
  const [selected, setSelected] = useState<BrainDocName>(
    () => p.docs[0]?.name ?? "MEMORY.md",
  );
  const [drafts, setDrafts] = useState<ReadonlyMap<BrainDocName, string>>(
    () => new Map(),
  );
  const doc = p.docs.find((d) => d.name === selected) ?? p.docs[0];
  const dropDraft = (docName: BrainDocName) => {
    setDrafts((prev) => new Map([...prev].filter(([k]) => k !== docName)));
  };
  const finish = async (docName: BrainDocName, status: string, msg: string) => {
    await qc.invalidateQueries({ queryKey: trpc.brain.listDocs.queryKey() });
    dropDraft(docName);
    announceStatus(status);
    pushToast({ message: msg, tone: "success" });
  };
  const save = useMutation({
    mutationFn: (i: SaveDocInput) => client.brain.saveDoc.mutate(i),
    onSuccess: (_s, v) => finish(v.name, `Saved ${v.name}.`, `Saved ${v.name}`),
    onError: makeDocErr("save"),
  });
  const restore = useMutation({
    mutationFn: (n: BrainDocName) =>
      client.brain.restoreDoc.mutate({ name: n }),
    onSuccess: (_r, n) =>
      finish(n, `Restored previous version of ${n}.`, `Restored ${n}`),
    onError: makeDocErr("restore"),
  });
  const noDocs = (
    <BrainEmpty
      icon={null}
      title="No brain documents found"
      body="No prompt documents found on this host."
    />
  );
  if (doc === undefined) return noDocs;
  const { name, content } = doc;
  const value = drafts.get(name) ?? content;
  const dirty = value !== content;
  const pending = save.isPending
    ? "save"
    : restore.isPending
      ? "restore"
      : null;
  const lines = value === "" ? 0 : value.split("\n").length;
  const bytes = new TextEncoder().encode(value).length;
  const err = save.error ?? restore.error;
  const selectDoc = (next: BrainDocName) => {
    if (next === name) return;
    runSyncViewTransition(() => {
      setSelected(next);
    }, TAB_SWITCH_VT);
  };
  const onAction = (action: "save" | "discard" | "restore") => {
    if (action === "discard") {
      dropDraft(name);
      announceStatus(`Discarded unsaved edits to ${name}.`);
    } else if (action === "restore") restore.mutate(name);
    else if (dirty && pending === null) save.mutate({ name, content: value });
  };
  return (
    <div className="iris-brain-split">
      <DocSelectorList
        docs={p.docs}
        selectedName={name}
        drafts={drafts}
        onSelect={selectDoc}
      />
      <div className="iris-brain-pane">
        <DocEditorToolbar
          doc={doc}
          ids={[editorId, descId]}
          dirty={dirty}
          pending={pending}
          onAction={onAction}
        />
        {err === null ? null : (
          <div className="iris-error-banner" role="alert">
            {Loaded.messageOf(err)}
          </div>
        )}
        <textarea
          id={editorId}
          aria-describedby={descId}
          className="iris-brain-textarea"
          value={value}
          onChange={(e) => {
            setDrafts((prev) => new Map(prev).set(name, e.target.value));
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              onAction("save");
            }
          }}
        />
        <div className="iris-brain-foot">
          <span>{`${String(lines)} ${lines === 1 ? "line" : "lines"} · ${formatBrainDocBytes(bytes)}`}</span>
          <span>
            <span className="iris-desktop-only">⌘S / Ctrl+S to save · </span>
            Backed up to <code className="iris-inline-code">.last_good</code>
          </span>
        </div>
      </div>
    </div>
  );
}

export function BrainDocEditor() {
  const query = useQuery(useTRPC().brain.listDocs.queryOptions());
  return (
    <BrainQuery query={query} staleLabel="brain documents">
      {(data) => <BrainDocEditorWorkspace docs={data.docs} />}
    </BrainQuery>
  );
}
