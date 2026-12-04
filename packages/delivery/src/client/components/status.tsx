import { StatusGlyph, type Severity } from "@shepherdjerred/console-ui";
import {
  BanIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  ClockIcon,
  InfoIcon,
  LoaderCircleIcon,
  MinusIcon,
  OctagonAlertIcon,
  PauseCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { forwardRef, type ComponentProps, type ReactNode } from "react";

/** The running glyph: `StatusGlyph` takes any icon, so this one turns, unless motion is unwelcome. */
const RunningIcon: LucideIcon = forwardRef<
  SVGSVGElement,
  ComponentProps<LucideIcon>
>(({ className = "", ...props }, ref) => (
  <LoaderCircleIcon
    ref={ref}
    className={`${className} glyph-running`}
    {...props}
  />
));
RunningIcon.displayName = "RunningIcon";

type StatusMeta = {
  readonly severity: Severity;
  /** The state's own glyph, where the severity's would blur two states. */
  readonly icon: LucideIcon;
};

const DEFAULT_META: StatusMeta = { severity: "unknown", icon: CircleHelpIcon };

/**
 * How each Delivery state reads: its console-ui severity and a glyph of its
 * own, so running and watching (both "info"), or queued and awaiting approval
 * (both "warning"), stay apart without colour.
 */
const STATUS_META: Readonly<Record<string, StatusMeta>> = {
  succeeded: { severity: "ok", icon: CircleCheckIcon },
  verified: { severity: "ok", icon: CircleCheckIcon },
  settled: { severity: "ok", icon: CircleCheckIcon },
  granted: { severity: "ok", icon: CircleCheckIcon },
  failed: { severity: "error", icon: OctagonAlertIcon },
  alarmed: { severity: "error", icon: CircleAlertIcon },
  rejected: { severity: "error", icon: OctagonAlertIcon },
  running: { severity: "info", icon: RunningIcon },
  watching: { severity: "info", icon: InfoIcon },
  awaiting_approval: { severity: "warning", icon: PauseCircleIcon },
  queued: { severity: "warning", icon: ClockIcon },
  pending: { severity: "warning", icon: ClockIcon },
  canceled: { severity: "unknown", icon: BanIcon },
  not_started: { severity: "unknown", icon: MinusIcon },
  unmonitored: { severity: "unknown", icon: MinusIcon },
  expired: { severity: "unknown", icon: ClockIcon },
  unknown: DEFAULT_META,
};

export function statusLabel(value: string) {
  return value.replaceAll("_", " ");
}

/**
 * A Delivery state as console-ui's `StatusGlyph`: glyph, words and colour, so
 * no channel carries it alone. `value` picks the severity and glyph; `label`
 * replaces the words when a page has its own for that state, such as a
 * commit's "Deployed" or "CI failed".
 */
export function Status({
  value,
  label,
  hideLabel = false,
}: {
  value: string;
  label?: ReactNode;
  /** Shows the glyph alone; the words stay for a screen reader. */
  hideLabel?: boolean;
}) {
  const { severity, icon } = STATUS_META[value] ?? DEFAULT_META;
  return (
    <StatusGlyph
      severity={severity}
      label={label ?? statusLabel(value)}
      icon={icon}
      hideLabel={hideLabel}
    />
  );
}
