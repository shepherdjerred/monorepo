import {
  Chip,
  CodeBlock,
  CopyButton,
  DataTable,
  DescriptionList,
  Disclosure,
  ExactTime,
  Section,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { z } from "zod";
import type {
  BreadcrumbView,
  EventDetail,
  EventLink,
  ExceptionView,
  StackFrameView,
} from "#shared/event-contract.ts";
import { groupStackFrames } from "./format.ts";

function formatFrameLocation(frame: StackFrameView): string {
  const base = frame.filename ?? frame.module ?? "<anonymous>";
  if (frame.lineno === null) {
    return base;
  }
  return frame.colno === null
    ? `${base}:${String(frame.lineno)}`
    : `${base}:${String(frame.lineno)}:${String(frame.colno)}`;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** The source lines around a frame, numbered as in the file. */
function FrameSourceContext({
  frame,
}: {
  readonly frame: StackFrameView;
}): React.JSX.Element | null {
  const hasContext =
    frame.contextLine !== null ||
    frame.preContext.length > 0 ||
    frame.postContext.length > 0;
  if (!hasContext) {
    return null;
  }
  const activeLine = frame.lineno ?? frame.preContext.length + 1;
  const lines = [
    ...frame.preContext,
    ...(frame.contextLine === null ? [] : [frame.contextLine]),
    ...frame.postContext,
  ];
  return (
    <CodeBlock
      code={lines.join("\n")}
      label={`Source around ${formatFrameLocation(frame)}`}
      lineNumbers
      firstLine={activeLine - frame.preContext.length}
      {...(frame.contextLine === null
        ? {}
        : { activeLine: frame.preContext.length + 1 })}
    />
  );
}

function StackFrameRow({
  frame,
  showContext,
}: {
  readonly frame: StackFrameView;
  readonly showContext: boolean;
}): React.JSX.Element {
  const varEntries = frame.vars === null ? [] : Object.entries(frame.vars);
  return (
    <div className="er-frame">
      <div className="er-frame-head">
        <span className="er-frame-loc ui-mono">
          {formatFrameLocation(frame)}
        </span>
        <span className="ui-muted">
          in <code className="ui-mono">{frame.function ?? "<anonymous>"}</code>
        </span>
        {frame.inApp ? (
          <Chip label="Scope" value="in-app" severity="info" />
        ) : null}
      </div>
      {showContext ? <FrameSourceContext frame={frame} /> : null}
      {varEntries.length > 0 ? (
        <Disclosure title="Local variables" count={varEntries.length}>
          <CodeBlock
            code={json(frame.vars)}
            label={`Local variables in ${frame.function ?? "<anonymous>"}`}
          />
        </Disclosure>
      ) : null}
    </div>
  );
}

function ExceptionBlock({
  exception,
  isCause,
}: {
  readonly exception: ExceptionView;
  readonly isCause: boolean;
}): React.JSX.Element {
  const groups = groupStackFrames(exception.frames);
  return (
    <article className="er-exception">
      <div className="er-exception-head">
        {isCause ? <span className="ui-muted">Caused by</span> : null}
        <span className="er-exception-title ui-mono">
          <strong>{exception.type}</strong>
          {exception.value.length > 0 ? `: ${exception.value}` : ""}
        </span>
        {exception.mechanismType === null ? null : (
          <Chip label="Mechanism" value={exception.mechanismType} />
        )}
        {exception.handled === null ? null : (
          <Chip
            label="Handled"
            value={exception.handled ? "yes" : "no"}
            severity={exception.handled ? "warning" : "error"}
          />
        )}
      </div>
      {groups.length === 0 ? (
        <State kind="empty">No stack frames captured.</State>
      ) : (
        groups.map((group) => {
          if (group.kind === "app") {
            return (
              <StackFrameRow
                key={`app-${String(group.index)}`}
                frame={group.frame}
                showContext
              />
            );
          }
          const count = group.frames.length;
          return (
            <Disclosure
              key={`vendor-${String(group.startIndex)}`}
              title={
                count === 1
                  ? "1 vendor frame"
                  : `${String(count)} vendor frames`
              }
            >
              {group.frames.map((vendorFrame, offset) => (
                <StackFrameRow
                  key={`vendor-${String(group.startIndex + offset)}`}
                  frame={vendorFrame}
                  showContext={false}
                />
              ))}
            </Disclosure>
          );
        })
      )}
    </article>
  );
}

/** A breadcrumb has no id of its own; its place in the trail keys it. */
type Crumb = BreadcrumbView & { readonly index: number };

const BREADCRUMB_COLUMNS: readonly DataTableColumn<Crumb>[] = [
  {
    key: "timestamp",
    header: "Time",
    render: (crumb) => (
      <span className="ui-muted">
        {crumb.timestamp === null ? (
          "—"
        ) : (
          <ExactTime value={crumb.timestamp} precision="second" />
        )}
      </span>
    ),
  },
  {
    key: "category",
    header: "Category",
    render: (crumb) => (
      <span className="ui-mono">
        {crumb.category ?? crumb.type ?? "default"}
      </span>
    ),
  },
  {
    key: "level",
    header: "Level",
    render: (crumb) => (
      <span className="ui-mono ui-muted">{crumb.level ?? "info"}</span>
    ),
  },
  {
    key: "message",
    header: "Message",
    render: (crumb) =>
      crumb.message ?? (crumb.data === null ? "—" : JSON.stringify(crumb.data)),
  },
];

function BreadcrumbsSection({
  breadcrumbs,
}: {
  readonly breadcrumbs: readonly BreadcrumbView[];
}): React.JSX.Element | null {
  if (breadcrumbs.length === 0) {
    return null;
  }
  return (
    <Section title="Breadcrumbs" count={breadcrumbs.length}>
      <DataTable
        caption="Breadcrumbs"
        hideCaption
        rows={breadcrumbs.map((crumb, index) => ({ ...crumb, index }))}
        rowKey={(crumb) => String(crumb.index)}
        columns={BREADCRUMB_COLUMNS}
      />
    </Section>
  );
}

function RelatedSection({
  links,
}: {
  readonly links: readonly EventLink[];
}): React.JSX.Element | null {
  return links.length === 0 ? null : (
    <Section title="Related">
      <div className="ui-chips er-tags">
        {links.map((link) => (
          <Chip key={link.kind} href={link.url} external>
            {link.label}
          </Chip>
        ))}
      </div>
    </Section>
  );
}

function TagsSection({
  event,
}: {
  readonly event: EventDetail;
}): React.JSX.Element | null {
  const tagEntries = Object.entries(event.tags);
  const sdkLabel =
    event.sdk?.name === null || event.sdk?.name === undefined
      ? null
      : `${event.sdk.name}${event.sdk.version === null ? "" : `@${event.sdk.version}`}`;
  return sdkLabel === null && tagEntries.length === 0 ? null : (
    <Section title="Tags">
      <div className="ui-chips er-tags">
        {tagEntries.map(([key, value]) => (
          <Chip key={key} label={key} value={value} />
        ))}
        {sdkLabel === null ? null : <Chip label="sdk" value={sdkLabel} />}
      </div>
    </Section>
  );
}

const FlatContextSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);

/** Plain facts read as a list; anything nested stays JSON. */
function ContextBody({
  name,
  value,
}: {
  readonly name: string;
  readonly value: unknown;
}): React.JSX.Element {
  const flat = FlatContextSchema.safeParse(value);
  return flat.success ? (
    <DescriptionList
      label={`Context ${name}`}
      items={Object.entries(flat.data).map(([label, fact]) => ({
        label,
        value: String(fact),
        mono: true,
      }))}
    />
  ) : (
    <CodeBlock code={json(value)} label={`Context ${name}`} />
  );
}

function ContextSection({
  event,
}: {
  readonly event: EventDetail;
}): React.JSX.Element | null {
  const entries = [
    ...(event.request === null ? [] : ([["request", event.request]] as const)),
    ...Object.entries(event.contexts),
  ];
  return entries.length === 0 ? null : (
    <Section title="Context">
      {entries.map(([name, value]) => (
        <Disclosure key={name} title={name} defaultOpen>
          <ContextBody name={name} value={value} />
        </Disclosure>
      ))}
    </Section>
  );
}

export function EventInspectorPanels({
  event,
}: {
  readonly event: EventDetail | null;
}): React.JSX.Element {
  if (event === null) {
    return (
      <State kind="empty">
        No stored event occurrences remain for this issue.
      </State>
    );
  }

  return (
    <>
      <RelatedSection links={event.links} />
      <TagsSection event={event} />
      <Section
        title="Stacktrace"
        {...(event.exceptions.length > 0
          ? {
              count: `${String(event.exceptions.length)} ${event.exceptions.length === 1 ? "exception" : "exceptions"}`,
            }
          : {})}
        actions={
          event.stacktraceMd.length > 0 ? (
            <CopyButton
              text={event.stacktraceMd}
              label="Copy Markdown"
              variant="text"
            />
          ) : undefined
        }
      >
        {event.exceptions.length > 0 ? (
          // The thrown error is last in the event; read down to its root cause.
          event.exceptions
            .toReversed()
            .map((exception, depth) => (
              <ExceptionBlock
                key={`exc-${String(depth)}`}
                exception={exception}
                isCause={depth > 0}
              />
            ))
        ) : (
          <CodeBlock
            code={
              event.stacktraceMd.length > 0
                ? event.stacktraceMd
                : "No exception stacktrace recorded on this event."
            }
            label="Formatted event summary"
            wrap
          />
        )}
      </Section>

      <ContextSection event={event} />
      <BreadcrumbsSection breadcrumbs={event.breadcrumbs} />

      <Disclosure title="Raw Event JSON">
        <CodeBlock code={json(event.rawData)} label="Raw event JSON" />
      </Disclosure>
    </>
  );
}
