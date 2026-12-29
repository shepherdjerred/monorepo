import { useState } from "react";
import {
  ArrowUpRightIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  CopyIcon,
  CrosshairIcon,
  TerminalIcon,
  type LucideIcon,
} from "lucide-react";
import { RouterLink } from "./router.tsx";
import {
  Chip,
  ContextMenu,
  MenuItem,
  MenuLinkItem,
  MenuSeparator,
  StatusGlyph,
  type Severity,
} from "@shepherdjerred/console-ui";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagsExceptionMetadata } from "@shepherdjerred/feature-flags/flags-wire.ts";
import {
  deploymentPath,
  flagPath,
  flagState,
  type FlagState,
} from "./model.ts";
import { FlagsPolish } from "./polish.tsx";
import {
  EXCEPTION_STATUS_LABEL,
  deploymentSearchSuffix,
  exceptionSeverity,
  isOverdueException,
} from "./views/review-model.ts";

/*
 * On is ok (green). Off is neutral (`unknown`'s grey) rather than an error:
 * a switched-off flag is a normal state, not a fault. Targeted is info (blue):
 * it is neither on nor off for everyone. `unknown`'s "?" glyph would read as
 * "we do not know", so Off draws a minus and Targeted a crosshair.
 */
const BADGES: Readonly<
  Record<
    Exclude<FlagState["kind"], "variant">,
    { readonly severity: Severity; readonly icon: LucideIcon }
  >
> = {
  on: { severity: "ok", icon: CircleCheckIcon },
  off: { severity: "unknown", icon: CircleMinusIcon },
  targeted: { severity: "info", icon: CrosshairIcon },
};

/** A boolean's state as a status glyph and word; a variant's value as mono text. */
export function FlagStateCell({
  flag,
}: {
  readonly flag: FlagValue;
}): React.JSX.Element {
  const state = flagState(flag);
  if (state.kind === "variant") {
    return (
      <span className="ui-mono ui-truncate fl-value" title={state.label}>
        {state.label}
      </span>
    );
  }
  const badge = BADGES[state.kind];
  return (
    <StatusGlyph
      severity={badge.severity}
      label={state.label}
      icon={badge.icon}
    />
  );
}

function ExceptionStatusChip({
  exception,
}: {
  readonly exception: FlagsExceptionMetadata;
}): React.JSX.Element {
  const overdue = isOverdueException(exception);
  const label = EXCEPTION_STATUS_LABEL[exception.status];
  return (
    <Chip
      severity={exceptionSeverity(exception)}
      title={
        overdue && exception.reviewBy !== undefined
          ? `${label} · overdue since ${exception.reviewBy}`
          : exception.reason
      }
    >
      {overdue ? `${label} · overdue` : label}
    </Chip>
  );
}

export type FlagTableProps = {
  readonly catalog: string;
  readonly stage: string;
  readonly flags: readonly FlagValue[];
  /** Inventory descriptions by key, shown muted under each key. */
  readonly descriptions?: ReadonlyMap<string, string> | undefined;
  /** Declared exception metadata by key, shown as a compact chip for off/targeted flags. */
  readonly exceptions?: ReadonlyMap<string, FlagsExceptionMetadata> | undefined;
  readonly selectedKey: string | undefined;
  /** The active search; links carry it so a row click keeps the filter. */
  readonly query: string;
  /** Active lifecycle status filter; links carry it when not `"all"`. */
  readonly statusFilter?: string | undefined;
};

/** Flag, State and Type for each flag; the selected row is `aria-current`. */
export function FlagTable({
  catalog,
  stage,
  flags,
  descriptions,
  exceptions,
  selectedKey,
  query,
  statusFilter,
}: FlagTableProps): React.JSX.Element {
  const [menuKey, setMenuKey] = useState<string | undefined>(undefined);
  const [menuOpen, setMenuOpen] = useState(false);
  const suffix = deploymentSearchSuffix(query, statusFilter);
  const deploymentId = `${catalog}/${stage}`;
  const deploymentHref = deploymentPath(catalog, stage);
  return (
    <ContextMenu
      label={menuKey === undefined ? "Flag actions" : `Actions for ${menuKey}`}
      targets="tbody tr[data-flag-key]"
      open={menuOpen}
      onOpenChange={(next, { target }) => {
        if (!next) {
          setMenuOpen(false);
          return;
        }
        const key =
          target instanceof HTMLElement ? target.dataset["flagKey"] : undefined;
        if (key === undefined) return;
        setMenuKey(key);
        setMenuOpen(true);
      }}
      menu={
        menuKey === undefined ? null : (
          <>
            <MenuItem
              icon={CopyIcon}
              onSelect={() => {
                void FlagsPolish.copyToClipboard("flag key", menuKey);
              }}
            >
              Copy flag key
            </MenuItem>
            <MenuItem
              icon={TerminalIcon}
              description={FlagsPolish.flagGetCommand(deploymentId, menuKey)}
              onSelect={() => {
                void FlagsPolish.copyToClipboard(
                  "CLI command",
                  FlagsPolish.flagGetCommand(deploymentId, menuKey),
                );
              }}
            >
              Copy toolkit flags get
            </MenuItem>
            <MenuSeparator />
            <MenuLinkItem
              icon={ArrowUpRightIcon}
              href={deploymentHref}
              description={deploymentId}
              render={<RouterLink href={deploymentHref} />}
            >
              Jump to deployment
            </MenuLinkItem>
          </>
        )
      }
    >
      <div
        className="ui-table-scroll"
        tabIndex={0}
        role="region"
        aria-label={`${deploymentId} flags`}
      >
        <table className="ui-table fl-table" data-stack="">
          <thead>
            <tr>
              <th scope="col">Flag</th>
              <th scope="col">State</th>
              <th scope="col">Type</th>
            </tr>
          </thead>
          <tbody>
            {flags.map((flag) => {
              const selected = flag.key === selectedKey;
              const description = descriptions?.get(flag.key);
              const exception = exceptions?.get(flag.key);
              const state = flagState(flag);
              const showException =
                exception !== undefined &&
                (state.kind === "off" || state.kind === "targeted");
              return (
                <tr
                  key={flag.key}
                  data-flag-key={flag.key}
                  data-current={selected ? "" : undefined}
                >
                  <th scope="row" data-label="Flag">
                    <RouterLink
                      className="ui-row-link fl-key"
                      href={`${flagPath(catalog, stage, flag.key)}${suffix}`}
                      aria-current={selected ? "page" : undefined}
                    >
                      {flag.key}
                    </RouterLink>
                    {description === undefined ? null : (
                      <span className="fl-desc" title={description}>
                        {description}
                      </span>
                    )}
                  </th>
                  <td data-label="State">
                    {showException ? (
                      <span className="fl-state-cell">
                        <FlagStateCell flag={flag} />
                        <ExceptionStatusChip exception={exception} />
                      </span>
                    ) : (
                      <FlagStateCell flag={flag} />
                    )}
                  </td>
                  <td className="ui-muted" data-label="Type">
                    {flag.type}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </ContextMenu>
  );
}
