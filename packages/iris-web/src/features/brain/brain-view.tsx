import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { Loaded } from "@shepherdjerred/loaded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  BookOpen,
  Code2,
  Eye,
  FileCode2,
  MessageSquare,
  Sparkles,
} from "lucide-react";
import { createElement, useId, useState } from "react";
import * as BrainDoc from "#src/features/brain/brain-doc-editor.tsx";
import * as FM from "#src/features/brain/frontmatter.ts";
import { useIsCompactViewport } from "#src/features/mobile/mobile-hooks.ts";
import { MobileSheetDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import { runSyncViewTransition } from "#src/sync/view-transitions.ts";

const TAB_VT = { types: ["tab-switch"] } as const;
const switchTab = <T,>(cur: T, next: T, set: (v: T) => void) => {
  if (cur === next) return;
  runSyncViewTransition(() => {
    set(next);
  }, TAB_VT);
};

type NavProp = {
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
};
type BrainTabId = "docs" | "skills" | "heartbeat";
const OUTCOMES = {
  never: "Not run",
  quiet_hours: "Quiet hours",
  unchanged: "Unchanged ($0.00)",
  silent: "All clear",
  notified: "Notified",
  error: "Error",
} as const;
type HeartbeatOutcome = keyof typeof OUTCOMES;

const TAB_ITEMS = (
  [
    ["docs", "Memory & Instructions", FileCode2, "Memory"],
    ["skills", "Skills", BookOpen],
    ["heartbeat", "Heartbeat Log", Activity, "Heartbeat"],
  ] as const
).map(([id, label, icon, shortLabel]) => ({
  id,
  label,
  ...(shortLabel === undefined ? {} : { shortLabel }),
  icon: createElement(icon, { size: 14, "aria-hidden": true }),
}));
const VIEW_MODES = [
  ["rendered", "Rendered", <Eye key="e" size={13} aria-hidden="true" />],
  ["raw", "Raw", <Code2 key="c" size={13} aria-hidden="true" />],
] as const;
const hbBadge = (o: HeartbeatOutcome) => (
  <span
    className={`iris-pill iris-hb-outcome${o === "silent" ? " iris-hb-badge-clear" : ""}`}
    data-outcome={o}
  >
    {OUTCOMES[o]}
  </span>
);

function SkillDetailPane(p: {
  readonly filename: string;
  readonly name: string;
  readonly inSheet?: boolean;
}) {
  const trpc = useTRPC();
  const [mode, setMode] = useState<"rendered" | "raw">("rendered");
  const q = useQuery(
    trpc.brain.readSkill.queryOptions({ filename: p.filename }),
  );
  const chips =
    q.data === undefined
      ? []
      : FM.formatSkillMetaChips(FM.parseSkillFrontmatter(q.data.content).meta);
  const updatedAt = q.data?.updatedAt ?? "";
  const upd =
    updatedAt === ""
      ? ""
      : `Updated ${BrainDoc.formatBrainTimestamp(updatedAt)}`;
  const sheetCls = p.inSheet === true ? " iris-brain-pane-sheet" : "";
  return (
    <div className={`iris-brain-pane${sheetCls}`}>
      <div className="iris-brain-pane-bar">
        <div>
          {p.inSheet === true ? (
            upd !== "" && <span className="iris-message-meta">{upd}</span>
          ) : (
            <>
              <h2 className="iris-lib-title">{p.name}</h2>
              <span className="iris-message-meta">
                <code className="iris-inline-code">{p.filename}</code>
                {upd === "" ? "" : ` · ${upd}`}
              </span>
            </>
          )}
          {chips.length > 0 && (
            <div className="iris-skill-meta-chips" aria-label="Skill metadata">
              {chips.map((c) => (
                <span key={c} className="iris-pill">
                  {c}
                </span>
              ))}
            </div>
          )}
        </div>
        <div
          className="iris-surface-chips"
          role="group"
          aria-label="Skill view format"
        >
          {VIEW_MODES.map(([val, text, icon]) => (
            <button
              key={val}
              type="button"
              className="iris-surface-chip"
              aria-pressed={mode === val}
              onClick={() => {
                switchTab(mode, val, setMode);
              }}
            >
              {icon} {text}
            </button>
          ))}
        </div>
      </div>
      <BrainDoc.BrainQuery query={q} staleLabel="skill content">
        {(doc) =>
          mode === "rendered" ? (
            <div className="iris-brain-body">
              <SafeMarkdown
                content={FM.parseSkillFrontmatter(doc.content).body}
                keyPrefix={`brain-skill-${doc.filename}`}
              />
            </div>
          ) : (
            <pre className="iris-brain-raw">
              <code>{doc.content}</code>
            </pre>
          )
        }
      </BrainDoc.BrainQuery>
    </div>
  );
}

function BrainSkillsPanel() {
  const trpc = useTRPC();
  const isCompact = useIsCompactViewport();
  const q = useQuery(trpc.host.listSkills.queryOptions());
  const [selected, setSelected] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  return (
    <BrainDoc.BrainQuery query={q} staleLabel="skills">
      {(data) => {
        const active =
          data.skills.find((s) => s.filename === selected) ?? data.skills[0];
        if (active === undefined)
          return (
            <BrainDoc.BrainEmpty
              icon={<Sparkles size={26} aria-hidden="true" />}
              title="No skills installed"
              body="Markdown skills under Iris home appear here."
            />
          );
        const detail = (
          <SkillDetailPane
            key={active.filename}
            filename={active.filename}
            name={active.name}
            inSheet={isCompact}
          />
        );
        return (
          <div className="iris-brain-split">
            <ul className="iris-brain-list" role="list">
              {data.skills.map((s, idx) => {
                const desc = FM.stripInlineMarkdown(s.description);
                const cur =
                  (!isCompact || sheetOpen) && active.filename === s.filename;
                return (
                  <li
                    key={s.filename}
                    className={idx >= 8 ? "iris-msg-deferred" : undefined}
                  >
                    <button
                      type="button"
                      className="iris-brain-nav"
                      aria-current={cur ? "true" : undefined}
                      onClick={() => {
                        if (isCompact) {
                          setSelected(s.filename);
                          setSheetOpen(true);
                        } else
                          switchTab(active.filename, s.filename, setSelected);
                      }}
                    >
                      <span
                        className="iris-brain-nav-title iris-skill-card-title"
                        title={s.name}
                      >
                        {s.name}
                      </span>
                      <span className="iris-message-meta iris-brain-mono iris-skill-card-title">
                        {s.filename}
                      </span>
                      {desc !== "" && (
                        <span className="iris-brain-nav-desc">{desc}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {isCompact ? (
              <MobileSheetDialog
                open={sheetOpen}
                title={active.name}
                subtitle={active.filename}
                onClose={() => {
                  setSheetOpen(false);
                }}
              >
                {sheetOpen ? detail : null}
              </MobileSheetDialog>
            ) : (
              <div className="iris-brain-skill-desktop">{detail}</div>
            )}
          </div>
        );
      }}
    </BrainDoc.BrainQuery>
  );
}

function HeartbeatPanel(p: NavProp) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const qc = useQueryClient();
  const statusQ = useQuery(trpc.heartbeat.status.queryOptions());
  const historyQ = useQuery(trpc.heartbeat.history.queryOptions({ limit: 50 }));
  const runNow = useMutation({
    mutationFn: () => client.heartbeat.runNow.mutate(),
    onSuccess: (res) => {
      const keys = [
        trpc.heartbeat.status.queryKey(),
        trpc.heartbeat.history.queryKey(),
        trpc.sessions.list.queryKey(),
        trpc.sessions.get.queryKey({ sessionId: "home" }),
      ];
      for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
      announceStatus(`Heartbeat finished: ${res.summary}`);
    },
  });
  return (
    <>
      <BrainDoc.BrainQuery query={statusQ} staleLabel="heartbeat status">
        {(s) => (
          <section className="iris-hb-summary">
            <div className="iris-surface-bar">
              <div>
                <h2 className="iris-lib-title">Proactive Heartbeat</h2>
                <span className="iris-message-meta">
                  {s.lastSummary ??
                    "Zero-token snapshot diff before waking Iris."}
                </span>
              </div>
              <button
                type="button"
                className="iris-btn iris-btn-primary iris-btn-sm"
                disabled={runNow.isPending}
                onClick={() => {
                  runNow.mutate();
                }}
              >
                <Activity size={14} aria-hidden="true" />{" "}
                {runNow.isPending ? "Running…" : "Run heartbeat now"}
              </button>
            </div>
            {runNow.error !== null && (
              <div className="iris-error-banner" role="alert">
                {Loaded.messageOf(runNow.error)}
              </div>
            )}
            <dl className="iris-hb-stats iris-hb-grid">
              {(
                [
                  ["Schedule", s.schedule],
                  ["Quiet hours", s.quietHours],
                  ["Last outcome", hbBadge(s.lastOutcome)],
                  ["Last run", BrainDoc.formatBrainTimestamp(s.lastRunAt)],
                ] as const
              ).map(([label, val]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{val}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </BrainDoc.BrainQuery>
      <h2 className="iris-surface-kicker">Recent Ticks</h2>
      <BrainDoc.BrainQuery query={historyQ} staleLabel="heartbeat log">
        {(history) =>
          history.entries.length === 0 ? (
            <BrainDoc.BrainEmpty
              icon={<Activity size={24} aria-hidden="true" />}
              title="No heartbeat ticks yet"
              body="Scheduled checks and manual runs appear here with outcomes and Home links."
            />
          ) : (
            <ol className="iris-brain-list" role="list">
              {history.entries.map((e, i) => (
                <li key={`${e.timestamp}-${String(i)}`} className="iris-hb-row">
                  <div className="iris-surface-bar">
                    <div className="iris-surface-chips">
                      {hbBadge(e.outcome)}
                      <span className="iris-pill">
                        {e.trigger === "manual" ? "Manual" : "Scheduled"}
                      </span>
                      <time className="iris-lib-meta" dateTime={e.timestamp}>
                        {BrainDoc.formatBrainTimestamp(e.timestamp)}
                      </time>
                    </div>
                    {(e.messageId ?? "") !== "" && (
                      <button
                        type="button"
                        className="iris-btn iris-btn-sm"
                        onClick={() => {
                          p.onNavigateSession("home", e.messageId);
                        }}
                      >
                        <MessageSquare size={13} aria-hidden="true" /> View in
                        Home
                      </button>
                    )}
                  </div>
                  <p>{e.summary}</p>
                </li>
              ))}
            </ol>
          )
        }
      </BrainDoc.BrainQuery>
    </>
  );
}

export function BrainView(p: NavProp) {
  const uid = useId();
  const [tab, setTab] = useState<BrainTabId>("docs");
  return (
    <main className="iris-surface-main">
      <div className="iris-surface-inner">
        <p className="iris-surface-subtitle">
          Edit Iris memory and instructions, inspect installed skills, and
          review heartbeat ticks.
        </p>
        <BrainDoc.BrainTabList
          uid={uid}
          label="Agent Brain sections"
          tabs={TAB_ITEMS}
          active={tab}
          onSelect={(next) => {
            switchTab(tab, next, setTab);
          }}
        />
        <div
          role="tabpanel"
          aria-labelledby={`${uid}-tab-${tab}`}
          className="iris-ui-stack"
        >
          {tab === "docs" ? (
            <BrainDoc.BrainDocEditor />
          ) : tab === "skills" ? (
            <BrainSkillsPanel />
          ) : (
            <HeartbeatPanel onNavigateSession={p.onNavigateSession} />
          )}
        </div>
      </div>
    </main>
  );
}
