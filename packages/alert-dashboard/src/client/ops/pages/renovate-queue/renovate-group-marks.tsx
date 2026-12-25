import { StatusGlyph } from "@shepherdjerred/console-ui";
import {
  ClockIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "lucide-react";

import type { PullRequest } from "./renovate-group-facts.ts";
import type { UpdateState } from "./renovate-group-state.ts";
import { ExtLink } from "#client/ops/pages/renovate-helpers.tsx";

const KIND_ICON = {
  security: ShieldAlertIcon,
  breaking: TriangleAlertIcon,
  waiting: ClockIcon,
};

/** An update's state; security and breaking also colour their word. */
export function StateGlyph({
  state,
}: {
  readonly state: UpdateState;
}): React.JSX.Element {
  const { kind, severity, label } = state;
  return (
    <span className="ren-state-glyph" data-kind={kind}>
      <StatusGlyph
        severity={severity}
        label={label}
        {...(kind === undefined ? {} : { icon: KIND_ICON[kind] })}
      />
    </span>
  );
}

/** Marks an update that fixes an advisory the scan names, in any state. */
export function FixMark({
  version,
}: {
  /** The version with the fix, if it is not the one the row offers. */
  readonly version: string | undefined;
}): React.JSX.Element {
  return (
    <span className="ren-fix">
      <ShieldCheckIcon aria-hidden="true" />
      {version === undefined
        ? "Vulnerability fix"
        : `Vulnerability fix in ${version}`}
    </span>
  );
}

/** A pull request and, if the scan knows it, its state. */
export function PullLink({
  pull,
}: {
  readonly pull: PullRequest;
}): React.JSX.Element {
  const { url, number, state } = pull;
  return (
    <ExtLink href={url}>
      {state === undefined ? `PR #${number}` : `PR #${number} ${state}`}
    </ExtLink>
  );
}
