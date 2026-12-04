import { Section, Tabs } from "@shepherdjerred/console-ui";
import { useState } from "react";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";

import {
  reportDetailSearch,
  type DetailViewMode,
} from "#client/routes/search.ts";

const DETAIL_VIEW_TABS: readonly {
  readonly id: DetailViewMode;
  readonly label: string;
}[] = [
  { id: "inspector", label: "Inspector" },
  { id: "email", label: "Rendered email" },
];

export function useDetailViewMode(): {
  readonly viewMode: DetailViewMode;
  readonly setView: (next: DetailViewMode) => void;
} {
  const viewMode = useRouteSearch(reportDetailSearch).view ?? "inspector";
  const update = useSearchUpdate();
  const setView = (next: DetailViewMode) => {
    update(
      { view: next === "inspector" ? undefined : next },
      { replace: true },
    );
  };
  return { viewMode, setView };
}

export function DetailViewTabs(p: {
  readonly ariaLabel: string;
  readonly viewMode: DetailViewMode;
  readonly onSelect: (next: DetailViewMode) => void;
}): React.JSX.Element {
  return (
    <div className="ui-toolbar">
      <div className="tabs-scroll">
        <Tabs
          label={p.ariaLabel}
          value={p.viewMode}
          onChange={p.onSelect}
          options={DETAIL_VIEW_TABS.map((tab) => ({
            value: tab.id,
            label: tab.label,
          }))}
        />
      </div>
    </div>
  );
}

export type EmailReceiptRow = {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
};

export function EmailPreviewPanel(p: {
  readonly htmlBody: string;
  readonly plainBody: string | null;
  readonly metadata?: readonly EmailReceiptRow[];
}): React.JSX.Element {
  const { htmlBody, plainBody, metadata } = p;
  const [format, setFormat] = useState<"html" | "text">("html");
  const hasPlain = plainBody !== null && plainBody.length > 0;
  const activeFormat = format === "text" && !hasPlain ? "html" : format;

  return (
    <Section
      title="Rendered email payload"
      actions={
        <Tabs
          label="Email body format"
          value={activeFormat}
          onChange={setFormat}
          options={[
            { value: "html", label: "HTML preview" },
            { value: "text", label: "Plain text", disabled: !hasPlain },
          ]}
        />
      }
    >
      <div className="rep-email-body">
        <p className="rep-panel-sub">
          Sandboxed HTML and plain-text projections stored with the run
        </p>

        {metadata === undefined || metadata.length === 0 ? null : (
          <dl className="rep-meta-grid rep-email-meta">
            {metadata.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd className={row.mono === false ? undefined : "mono"}>
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {activeFormat === "html" ? (
          <div className="rep-email-frame-wrap">
            <iframe
              sandbox=""
              title="Rendered email preview"
              srcDoc={htmlBody}
              className="rep-email-iframe"
            />
          </div>
        ) : (
          <pre className="rep-code-block rep-plain-email">{plainBody}</pre>
        )}
      </div>
    </Section>
  );
}
