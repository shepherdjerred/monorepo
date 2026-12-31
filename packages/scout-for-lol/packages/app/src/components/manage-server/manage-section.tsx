import { PageLoading } from "@scout-for-lol/design-system/domain/profile/page-states";
import {
  Panel,
  type PanelProps,
} from "@scout-for-lol/design-system/components/surfaces/panel";
import { useId, type ReactNode } from "react";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { FailureState } from "#src/components/page-notices.tsx";

/** One titled part of a management page, with its own action. */
export function ManageSection(props: {
  title: string;
  action?: ReactNode;
  variant?: PanelProps["variant"];
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Panel asChild variant={props.variant ?? "panel"}>
      <section aria-labelledby={id} className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={id} className={SECTION_HEADING}>
            {props.title}
          </h2>
          {props.action}
        </div>
        {props.children}
      </section>
    </Panel>
  );
}

/** A part of the page that is still loading, or could not be read. */
export function SectionPending(
  props:
    | { state: "loading" }
    | { state: "error"; title: string; onRetry: () => void },
) {
  return props.state === "loading" ? (
    <PageLoading shape="list" rows={3} label="Loading…" />
  ) : (
    <FailureState level={2} title={props.title} onRetry={props.onRetry} />
  );
}

/** A line saying there is nothing in a section yet. */
export function NothingYet(props: { children: ReactNode }) {
  return <p className="m-0 text-scout-subtle">{props.children}</p>;
}

/** What the last change did. */
export function ChangeNotice(props: {
  message: string | null;
  error: string | null;
}) {
  return (
    <>
      {props.error === null ? null : (
        <p role="alert" className="m-0 text-scout-danger">
          {props.error}
        </p>
      )}
      {props.message === null ? null : (
        <p role="status" className="m-0 text-scout-subtle">
          {props.message}
        </p>
      )}
    </>
  );
}
