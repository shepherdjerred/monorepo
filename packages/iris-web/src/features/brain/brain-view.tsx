import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  BookOpen,
  Code2,
  Eye,
  FileCode2,
  Sparkles,
} from "lucide-react";
import { createElement, useId, useState } from "react";
import * as BrainDoc from "#src/features/brain/brain-doc-editor.tsx";
import { BrainHeartbeatPanel } from "#src/features/brain/brain-heartbeat-panel.tsx";
import * as FM from "#src/features/brain/frontmatter.ts";
import { useIsCompactViewport } from "#src/features/mobile/mobile-hooks.ts";
import { MobileSheetDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { useTRPC } from "#src/sync/trpc.ts";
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
                        data-iris-tooltip={s.name}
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
            <BrainHeartbeatPanel onNavigateSession={p.onNavigateSession} />
          )}
        </div>
      </div>
    </main>
  );
}
