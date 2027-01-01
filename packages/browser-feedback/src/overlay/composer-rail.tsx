import { useId } from "react";
import { Download, Save, Send } from "lucide-react";
import { extractPinNotes } from "#domain/annotations.ts";
import {
  IssueKindSchema,
  UrgencySchema,
  type Annotation,
  type IssueKind,
  type TraceBundle,
  type TrackerProject,
} from "#domain/schemas.ts";
import { siteLabelForUrl } from "#domain/site-routing.ts";
import {
  DiagnosticsSection,
  PinNotesSection,
  type ComposerValues,
} from "./composer-sections.tsx";

type ComposerRailProps = {
  readonly values: ComposerValues;
  readonly onChange: (next: ComposerValues) => void;
  readonly hasScreenshot: boolean;
  readonly annotations: readonly Annotation[];
  readonly focusedPinId: string | null;
  readonly onUpdatePinNote: (id: string, note: string) => void;
  readonly onDeletePin: (id: string) => void;
  readonly trace: TraceBundle;
  readonly projects: readonly TrackerProject[];
  readonly trackerReachable: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly exportNotice: string | null;
  readonly onSubmit: () => void;
  readonly onSaveDraft: () => void;
  readonly onExportLocal: () => void;
  readonly onRequestScreenshot?: () => void;
};

const ISSUE_KINDS: readonly {
  readonly value: IssueKind;
  readonly label: string;
}[] = [
  { value: "bug", label: "Bug" },
  { value: "improvement", label: "Improvement" },
  { value: "feature", label: "Feature" },
  { value: "ops", label: "Ops" },
  { value: "research", label: "Research" },
];

function resolveProjectOptions(
  projects: readonly TrackerProject[],
  selectedSlug: string | null,
): readonly TrackerProject[] {
  if (selectedSlug === null || projects.some((p) => p.slug === selectedSlug)) {
    return projects;
  }
  return [
    {
      id: `suggested-${selectedSlug}`,
      slug: selectedSlug,
      name: selectedSlug,
      color: "#176b4d",
    },
    ...projects,
  ];
}

function ComposerMetaFields({
  values,
  onChange,
  projectOptions,
}: {
  readonly values: ComposerValues;
  readonly onChange: (next: ComposerValues) => void;
  readonly projectOptions: readonly TrackerProject[];
}): React.JSX.Element {
  const kindId = useId();
  const urgencyId = useId();
  const projectId = useId();
  return (
    <>
      <div className="bf-meta-grid">
        <div className="bf-field">
          <label htmlFor={kindId}>Kind</label>
          <select
            id={kindId}
            className="bf-select"
            value={values.kind}
            onChange={(event) => {
              const parsed = IssueKindSchema.safeParse(event.target.value);
              if (parsed.success) onChange({ ...values, kind: parsed.data });
            }}
          >
            {ISSUE_KINDS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="bf-field">
          <label htmlFor={urgencyId}>Urgency</label>
          <select
            id={urgencyId}
            className="bf-select"
            value={values.urgency ?? ""}
            onChange={(event) => {
              const raw = event.target.value;
              if (raw === "") {
                onChange({ ...values, urgency: null });
                return;
              }
              const parsed = UrgencySchema.safeParse(raw);
              if (parsed.success) onChange({ ...values, urgency: parsed.data });
            }}
          >
            <option value="">Untriaged</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </div>
      </div>

      <div className="bf-field">
        <label htmlFor={projectId}>Tracker Project (AI · Triage)</label>
        <select
          id={projectId}
          className="bf-select"
          value={values.projectSlug ?? ""}
          onChange={(event) => {
            const raw = event.target.value;
            onChange({ ...values, projectSlug: raw === "" ? null : raw });
          }}
        >
          <option value="">(Unassigned — groom later)</option>
          {projectOptions.map((project) => (
            <option key={project.slug} value={project.slug}>
              {project.name} ({project.slug})
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

export function ComposerRail({
  values,
  onChange,
  hasScreenshot,
  annotations,
  focusedPinId,
  onUpdatePinNote,
  onDeletePin,
  trace,
  projects,
  trackerReachable,
  submitting,
  error,
  exportNotice,
  onSubmit,
  onSaveDraft,
  onExportLocal,
  onRequestScreenshot,
}: ComposerRailProps): React.JSX.Element {
  const titleId = useId();
  const commentId = useId();

  const pins = extractPinNotes(annotations);
  const siteLabel = siteLabelForUrl(trace.page.url);
  const projectOptions = resolveProjectOptions(projects, values.projectSlug);

  return (
    <form
      className="bf-composer"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          onSubmit();
        }
      }}
    >
      <div className="bf-composer-scroll">
        {!trackerReachable && (
          <div className="bf-alert" data-tone="warn" role="status">
            Tracker is unreachable right now (tailnet-only). You can still save
            a draft for later retry or export PNG + trace locally.
          </div>
        )}

        <div className="bf-field">
          <label htmlFor={titleId}>Title</label>
          <input
            id={titleId}
            className="bf-input"
            type="text"
            required
            placeholder={`${siteLabel}: describe what looks wrong or TODO…`}
            value={values.title}
            onChange={(event) => {
              onChange({ ...values, title: event.target.value });
            }}
          />
        </div>

        <div className="bf-field">
          <label htmlFor={commentId}>Comment / Details (Markdown)</label>
          <textarea
            id={commentId}
            className="bf-textarea"
            placeholder="Expected vs actual behavior, repro steps, or notes…"
            value={values.comment}
            onChange={(event) => {
              onChange({ ...values, comment: event.target.value });
            }}
          />
        </div>

        {pins.length > 0 && (
          <PinNotesSection
            pins={pins}
            focusedPinId={focusedPinId}
            onUpdatePinNote={onUpdatePinNote}
            onDeletePin={onDeletePin}
          />
        )}

        <ComposerMetaFields
          values={values}
          onChange={onChange}
          projectOptions={projectOptions}
        />

        <DiagnosticsSection
          values={values}
          onChange={onChange}
          hasScreenshot={hasScreenshot}
          trace={trace}
          {...(onRequestScreenshot === undefined
            ? {}
            : { onRequestScreenshot })}
        />

        {error !== null && (
          <div className="bf-alert" data-tone="err" role="alert">
            {error}
          </div>
        )}
        {exportNotice !== null && (
          <div className="bf-alert" data-tone="ok" role="status">
            {exportNotice}
          </div>
        )}
      </div>

      <div className="bf-composer-footer">
        <div className="bf-btn-row">
          <button
            type="button"
            className="bf-btn"
            title="Download PNG, trace.json, and Markdown locally"
            onClick={onExportLocal}
          >
            <Download size={13} aria-hidden="true" />
            Export
          </button>
          <button
            type="button"
            className="bf-btn"
            title="Save draft locally in extension storage"
            onClick={onSaveDraft}
          >
            <Save size={13} aria-hidden="true" />
            Draft
          </button>
        </div>
        <button
          type="submit"
          className="bf-btn"
          data-variant="primary"
          disabled={submitting || values.title.trim().length === 0}
        >
          <Send size={13} aria-hidden="true" />
          {submitting ? "Sending…" : "Create Issue"}
        </button>
      </div>
    </form>
  );
}
