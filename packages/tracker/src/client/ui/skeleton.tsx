import type { ReactNode } from "react";
import { DescriptionList, Section } from "@shepherdjerred/console-ui";
import type { RowProperty } from "#client/views/display-options.ts";

/**
 * Placeholders shaped like what is loading. Each uses the real layout's
 * classes, so its rows, cards and headings sit exactly where the data will
 * land and nothing moves when it does. They shimmer only when motion is
 * welcome, and say what is loading to assistive technology without being a
 * live region: toasts are the app's only one.
 */
function Loading({
  what,
  className = "",
  children,
}: {
  what: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`skeleton ${className}`} aria-busy="true">
      <span className="sr-only">{`Loading ${what}…`}</span>
      <div className="skeleton-shape" aria-hidden="true">
        {children}
      </div>
    </div>
  );
}

/** One placeholder bar, as wide as the text it stands for. */
export function Bone({
  width,
  height,
  className = "",
}: {
  width: number | string;
  height?: number;
  className?: string;
}) {
  return (
    <span
      className={`bone ${className}`}
      style={{ width, ...(height === undefined ? {} : { height }) }}
    />
  );
}

// Varied widths read as text rather than as a grid of bars.
const titleWidths = [
  "62%",
  "48%",
  "71%",
  "39%",
  "56%",
  "66%",
  "44%",
  "58%",
  "51%",
  "69%",
];

function RowSkeleton({ index }: { index: number }) {
  return (
    <li className="issue-row">
      <span className="row-check" />
      <Bone width={20} height={14} className="row-priority bone-icon" />
      <Bone
        width={16}
        height={16}
        className="row-status bone-icon bone-round"
      />
      <span className="issue-row-main">
        <span className="row-id">
          <span className="identifier">
            <Bone width={38} />
          </span>
        </span>
        <span className="issue-row-title skeleton-title">
          <Bone width={titleWidths[index % titleWidths.length] ?? "50%"} />
        </span>
      </span>
      <span className="row-date">
        <Bone width={28} />
      </span>
      <Bone width={22} height={22} className="row-assignee bone-avatar" />
    </li>
  );
}

/** The issue list's first page: a group heading, when grouped, and rows. */
export function ListSkeleton({
  grouped,
  hidden,
}: {
  grouped: boolean;
  hidden: ReadonlySet<RowProperty>;
}) {
  return (
    <Loading what="issues" className="issue-list-frame">
      <ul
        className="issue-list skeleton-list"
        data-hidden={[...hidden].join(" ")}
      >
        {grouped && (
          <li className="group-row">
            <div className="group-heading">
              <h3 className="group-title">
                <span className="group-toggle">
                  <Bone width={14} height={14} className="bone-icon" />
                  <Bone width={72} />
                </span>
              </h3>
            </div>
          </li>
        )}
        {titleWidths.map((width, index) => (
          <RowSkeleton key={width} index={index} />
        ))}
      </ul>
    </Loading>
  );
}

/**
 * The view toolbar (console-ui's `FilterBar`): search and Filter, then
 * Sort, team and Display at the end, at their heights.
 */
export function ToolbarSkeleton() {
  return (
    <div className="view-toolbar">
      <div className="ui-toolbar ui-filterbar" aria-hidden="true">
        <Bone width={280} className="skeleton-control skeleton-search" />
        <Bone width={84} className="skeleton-control" />
        <span className="ui-toolbar-end ui-filterbar-end">
          <Bone width={150} className="skeleton-control" />
          <Bone width={104} className="skeleton-control" />
          <Bone width={88} className="skeleton-control" />
        </span>
      </div>
    </div>
  );
}

const skeletonColumns = [
  {
    id: "col-0",
    cards: [
      { id: "col-0-card-0", width: titleWidths[0] ?? "60%" },
      { id: "col-0-card-1", width: titleWidths[1] ?? "60%" },
      { id: "col-0-card-2", width: titleWidths[2] ?? "60%" },
    ],
  },
  {
    id: "col-1",
    cards: [
      { id: "col-1-card-0", width: titleWidths[3] ?? "60%" },
      { id: "col-1-card-1", width: titleWidths[4] ?? "60%" },
    ],
  },
  {
    id: "col-2",
    cards: [
      { id: "col-2-card-0", width: titleWidths[6] ?? "60%" },
      { id: "col-2-card-1", width: titleWidths[7] ?? "60%" },
      { id: "col-2-card-2", width: titleWidths[8] ?? "60%" },
    ],
  },
  {
    id: "col-3",
    cards: [{ id: "col-3-card-0", width: titleWidths[9] ?? "60%" }],
  },
] as const;

export function BoardSkeleton() {
  return (
    <Loading what="board" className="board">
      {skeletonColumns.map((column) => (
        <section className="board-column" key={column.id}>
          <h2 className="board-column-head">
            <Bone width={14} height={14} className="bone-icon bone-round" />
            <Bone width={64} />
          </h2>
          {column.cards.map((card) => (
            <div className="skeleton-card" key={card.id}>
              <div className="card-top">
                <Bone width={14} height={14} className="bone-icon bone-round" />
                <Bone width={38} />
              </div>
              <span className="card-title">
                <Bone width={card.width} />
              </span>
              <div className="card-bottom">
                <Bone width={14} height={14} className="bone-icon" />
                <span className="spacer" />
                <Bone width={20} height={20} className="bone-avatar" />
              </div>
            </div>
          ))}
        </section>
      ))}
    </Loading>
  );
}

/** An issue page or peek: its toolbar, title, description and properties. */
export function DetailSkeleton({
  identifier,
  peek = false,
}: {
  identifier: string;
  peek?: boolean;
}) {
  return (
    <Loading
      what={identifier}
      className={`issue-detail ${peek ? "is-peek" : ""}`}
    >
      <header className="detail-toolbar">
        <Bone width={70} />
        <span className="muted">/</span>
        <span className="identifier">{identifier}</span>
      </header>
      <div className="detail-grid">
        <div className="issue-main">
          <div className="detail-head">
            <div className="detail-title-heading skeleton-heading">
              <Bone width="58%" height={26} />
            </div>
            <div className="skeleton-paragraph">
              <Bone width="92%" />
              <Bone width="84%" />
              <Bone width="88%" />
              <Bone width="46%" />
            </div>
          </div>
        </div>
        <div className="issue-rail">
          <Section title="Properties" headingLevel={3}>
            <DescriptionList
              layout="rail"
              items={[
                "Status",
                "Priority",
                "Assignee",
                "Project",
                "Labels",
              ].map((name) => ({
                label: name,
                value: <Bone width="100%" height={28} className="bone-field" />,
              }))}
            />
          </Section>
        </div>
      </div>
    </Loading>
  );
}

export function ActivitySkeleton() {
  return (
    <Loading what="activity">
      <ol className="activity-list">
        {titleWidths.slice(0, 6).map((width) => (
          <li key={width}>
            <div className="activity-meta">
              <Bone width={22} height={22} className="bone-avatar" />
              <Bone width={80} />
              <Bone width={width} />
            </div>
          </li>
        ))}
      </ol>
    </Loading>
  );
}

export function ActorsSkeleton() {
  return (
    <Loading what="actors" className="actor-grid">
      {titleWidths.slice(0, 6).map((width) => (
        <div className="actor-card" key={width}>
          <Bone width={22} height={22} className="bone-avatar" />
          <Bone width={90} />
          <Bone width={width} />
          <Bone width="70%" />
        </div>
      ))}
    </Loading>
  );
}

export function SettingsSkeleton() {
  return (
    <Loading what="settings" className="settings-page">
      {[0, 1].map((section) => (
        <section key={section}>
          <Bone width={120} height={20} />
          <div className="skeleton-paragraph">
            <Bone width="60%" />
            <Bone width="40%" height={36} />
          </div>
        </section>
      ))}
    </Loading>
  );
}
