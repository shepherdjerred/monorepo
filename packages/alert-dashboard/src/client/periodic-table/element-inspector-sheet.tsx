import { RouterLink } from "@shepherdjerred/console-client";
import { CopyButton, Sheet, StatusGlyph } from "@shepherdjerred/console-ui";
import { ArrowRightIcon, ExternalLinkIcon } from "lucide-react";

import {
  CATEGORY_LABELS,
  SEVERITY_META,
  type PeriodicElement,
} from "./periodic-table-model.ts";

function formatAtomicNumber(n: number, total: number): string {
  return `${String(n).padStart(2, "0")} / ${String(total)}`;
}

function IdentityRows({
  element,
}: {
  readonly element: PeriodicElement;
}): React.JSX.Element {
  const { service } = element;
  const rows: readonly {
    readonly key: string;
    readonly value: string;
    readonly mono?: boolean;
  }[] = [
    {
      key: "Element",
      value: `${element.symbol} (#${String(element.atomicNumber)})`,
      mono: true,
    },
    { key: "Category", value: CATEGORY_LABELS[element.category] },
    ...(service.package === undefined
      ? []
      : [{ key: "Package", value: service.package, mono: true }]),
    ...(service.namespaces.length === 0
      ? []
      : [
          {
            key: "Namespace",
            value: service.namespaces.join(", "),
            mono: true,
          },
        ]),
    ...(service.argoApps.length === 0
      ? []
      : [
          { key: "ArgoCD app", value: service.argoApps.join(", "), mono: true },
        ]),
    ...(service.grafanaDashboards.length === 0
      ? []
      : [
          {
            key: "Grafana",
            value: service.grafanaDashboards.join(", "),
            mono: true,
          },
        ]),
  ];

  return (
    <dl className="pt-kv-list">
      {rows.map((row) => (
        <div key={row.key} className="pt-kv-row">
          <dt className="pt-kv-k">{row.key}</dt>
          <dd className={row.mono === true ? "pt-kv-v mono" : "pt-kv-v"}>
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Flat-hairline right-edge Element Inspector `Sheet` for a selected Periodic
 * Table service. Strictly read-only (`copy_cli_only`): inspects live status,
 * catalog identity, active signals, direct links, and a pinned copyable
 * `$ toolkit` command strip.
 */
export function ElementInspectorSheet({
  element,
  totalElements,
  onClose,
}: {
  readonly element: PeriodicElement | null;
  readonly totalElements: number;
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    <Sheet
      open={element !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      side="right"
      size="md"
      title={
        element === null ? (
          "Service inspector"
        ) : (
          <span className="pt-sheet-title-row">
            <span className="pt-sheet-specimen" data-cat={element.category}>
              <span className="pt-sheet-num mono">
                {formatAtomicNumber(element.atomicNumber, totalElements)}
              </span>
              <span className="pt-sheet-sym mono">{element.symbol}</span>
            </span>
            <span className="pt-sheet-heading">
              <span>{element.service.title}</span>
              <span className="pt-sheet-sub mono">
                {`${element.service.id} · ${CATEGORY_LABELS[element.category]}`}
              </span>
            </span>
          </span>
        )
      }
      actions={
        element === null ? undefined : (
          <div className="pt-cmd-strip">
            <code className="pt-cmd-code mono">
              <span className="pt-cmd-prompt" aria-hidden="true">
                $
              </span>{" "}
              {element.toolkitCommand}
            </code>
            <CopyButton
              text={element.toolkitCommand}
              label="Copy"
              variant="text"
            />
          </div>
        )
      }
    >
      {element === null ? null : (
        <div className="pt-sheet-bands">
          <div className="pt-sheet-band">
            <div className="pt-sheet-status-line">
              <StatusGlyph severity={element.severity} />
              <span className="pt-sheet-signal-count mono">
                {element.signals.length === 0
                  ? "0 active signals"
                  : `${String(element.signals.length)} active signal${element.signals.length === 1 ? "" : "s"}`}
              </span>
            </div>
            <p className="pt-sheet-note">{element.summaryNote}</p>
          </div>

          <div className="pt-sheet-band">
            <h3 className="pt-sheet-kicker">Identity</h3>
            <IdentityRows element={element} />
          </div>

          <div className="pt-sheet-band">
            <h3 className="pt-sheet-kicker">Active Signals</h3>
            {element.signals.length === 0 ? (
              <p className="pt-sheet-empty">
                No active signals for this service.
              </p>
            ) : (
              <ul className="pt-signal-list">
                {element.signals.slice(0, 6).map((signal) => {
                  const meta = SEVERITY_META[signal.severity];
                  const firstLink = signal.links[0];
                  return (
                    <li
                      key={signal.id}
                      className="pt-signal-item"
                      data-sev={signal.severity}
                    >
                      <span
                        className="pt-signal-tag mono"
                        data-sev={signal.severity}
                      >
                        <span aria-hidden="true">{meta.glyph}</span>{" "}
                        {signal.source}
                      </span>
                      {firstLink === undefined ? (
                        <span className="pt-signal-text">{signal.title}</span>
                      ) : (
                        <a
                          className="pt-signal-link"
                          href={firstLink.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {signal.title}
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="pt-sheet-band pt-sheet-band-links">
            <h3 className="pt-sheet-kicker">Direct Links</h3>
            <div className="pt-sheet-links">
              <RouterLink
                className="pt-sheet-link-row"
                href={`/services/${element.service.id}`}
                onClick={onClose}
              >
                <span>Open Service Detail</span>
                <span className="pt-sheet-link-meta mono">
                  {`/services/${element.service.id}`}
                  <ArrowRightIcon className="pt-link-icon" aria-hidden="true" />
                </span>
              </RouterLink>
              {element.directLinks.map((link) => (
                <a
                  key={link.url}
                  className="pt-sheet-link-row"
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>{link.label}</span>
                  <span className="pt-sheet-link-meta mono">
                    {link.kind}
                    <ExternalLinkIcon
                      className="pt-link-icon"
                      aria-hidden="true"
                    />
                  </span>
                </a>
              ))}
            </div>
          </div>
        </div>
      )}
    </Sheet>
  );
}
