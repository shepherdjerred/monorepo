import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { ContourMap } from "@scout-for-lol/design-system/art";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { useId, type ReactNode } from "react";

/**
 * Something could not be read. It never carries art, so a failure can't be
 * mistaken for a page with nothing on it.
 */
export function FailureState(props: {
  title: string;
  detail?: string;
  onRetry?: () => void;
  /** A way out, beside Retry. */
  also?: ReactNode;
  level?: 1 | 2;
}) {
  const id = useId();
  const { onRetry } = props;
  return (
    <PageState
      kind="unavailable"
      id={id}
      level={props.level ?? 1}
      title={props.title}
      {...(props.detail === undefined ? {} : { detail: props.detail })}
      {...(onRetry === undefined && props.also === undefined
        ? {}
        : {
            actions: (
              <>
                {onRetry === undefined ? null : (
                  <button
                    type="button"
                    className={chipVariants({ variant: "default" })}
                    onClick={onRetry}
                  >
                    Retry
                  </button>
                )}
                {props.also}
              </>
            ),
          })}
    />
  );
}

/** What was asked for is not there: say which, and the way on. */
export function MissingState(props: {
  title: string;
  actions?: ReactNode;
  level?: 1 | 2;
}) {
  const id = useId();
  return (
    <PageState
      kind="not-found"
      id={id}
      level={props.level ?? 1}
      title={props.title}
      art={<ContourMap layout="centre" />}
      {...(props.actions === undefined ? {} : { actions: props.actions })}
    />
  );
}
