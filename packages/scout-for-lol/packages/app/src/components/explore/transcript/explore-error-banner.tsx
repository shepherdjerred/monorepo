import { X } from "lucide-react";
import { Button } from "@scout-for-lol/design-system/components/button";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { WarningBanner } from "@scout-for-lol/design-system/domain/page/warning-banner";
import { Disclosure } from "#src/components/explore/explore-disclosure.tsx";

/** What went wrong with a turn, one way to try again, and the ids behind it. */
export function ExploreErrorBanner(props: {
  readonly pageError: string;
  readonly conversationId: string | null;
  readonly runId?: string | null | undefined;
  readonly retryTargetId?: string | null | undefined;
  readonly executedSteps: number;
  /** Left out when asking again would be refused the same way. */
  readonly onRetry: (() => void) | undefined;
  /** Offered in place of Retry. */
  readonly onDismiss: () => void;
}) {
  return (
    <div className="grid gap-2 text-left">
      <WarningBanner
        className={
          props.onRetry === undefined ? "[&>div>div]:flex-nowrap!" : ""
        }
        title={
          <span className="[overflow-wrap:anywhere]">{props.pageError}</span>
        }
        action={
          props.onRetry === undefined ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Dismiss"
              onClick={props.onDismiss}
            >
              <X aria-hidden="true" />
            </Button>
          ) : (
            <Chip onClick={props.onRetry}>Retry</Chip>
          )
        }
      />
      <Disclosure label="Technical details">
        <div className="rounded-2xl bg-scout-surface p-4 text-sm font-mono space-y-1 overflow-x-auto select-text">
          <div>
            <span className="text-scout-subtle">Error: </span>
            <span className="text-scout-danger font-semibold">
              {props.pageError}
            </span>
          </div>
          {props.conversationId !== null && (
            <div>
              <span className="text-scout-subtle">Conversation ID: </span>
              <span>{props.conversationId}</span>
            </div>
          )}
          {props.runId !== undefined && props.runId !== null && (
            <div>
              <span className="text-scout-subtle">Run ID: </span>
              <span>{props.runId}</span>
            </div>
          )}
          {props.retryTargetId !== undefined &&
            props.retryTargetId !== null && (
              <div>
                <span className="text-scout-subtle">Question ID: </span>
                <span>{props.retryTargetId}</span>
              </div>
            )}
          {props.executedSteps > 0 && (
            <div>
              <span className="text-scout-subtle">Executed steps: </span>
              <span>{props.executedSteps.toString()}</span>
            </div>
          )}
        </div>
      </Disclosure>
    </div>
  );
}
