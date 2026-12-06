import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactElement,
} from "react";
import { useDismissPanel } from "./use-dismiss-panel.ts";

type Props = Omit<ComponentPropsWithoutRef<"dialog">, "open" | "onClose"> & {
  onDismiss: () => void;
  visible?: boolean;
  modal?: boolean;
};

function outside(event: MouseEvent<HTMLDialogElement>): boolean {
  if (event.target !== event.currentTarget) return false;
  const box = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  );
}

export function GameDialog({
  onDismiss,
  children,
  visible = true,
  modal = true,
  ...props
}: Props): ReactElement {
  const ref = useDismissPanel<HTMLDialogElement>(
    visible && !modal,
    onDismiss,
    ".board-stage, .mat-dock",
  );
  const backdropPress = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (visible && dialog) {
      if (modal) dialog.showModal();
      else dialog.show();
    }
    return () => {
      dialog?.close();
    };
  }, [visible, modal, ref]);
  return (
    <dialog
      {...props}
      ref={ref}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        onDismiss();
      }}
      onPointerDown={(event) => {
        backdropPress.current = event.button === 0 && outside(event);
      }}
      onPointerCancel={() => {
        backdropPress.current = false;
      }}
      onClick={(event) => {
        if (backdropPress.current && outside(event)) {
          event.stopPropagation();
          onDismiss();
        }
        backdropPress.current = false;
      }}
    >
      {children}
      <div className="dialog-inspection-layer" />
    </dialog>
  );
}

export function ResumeDecision({
  label,
  onResume,
}: {
  label: string;
  onResume: () => void;
}): ReactElement {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      className="btn btn-primary resume-decision"
      onClick={onResume}
    >
      {label}
    </button>
  );
}

export function DecisionDialog({
  resumeLabel,
  children,
  ...props
}: Omit<Props, "onDismiss"> & { resumeLabel: string }): ReactElement {
  const [suspended, setSuspended] = useState(false);
  return (
    <>
      <GameDialog
        {...props}
        visible={!suspended}
        onDismiss={() => {
          setSuspended(true);
        }}
      >
        <div className="decision-board-link">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setSuspended(true);
            }}
          >
            View board
          </button>
        </div>
        {children}
      </GameDialog>
      {suspended && (
        <ResumeDecision
          label={resumeLabel}
          onResume={() => {
            setSuspended(false);
          }}
        />
      )}
    </>
  );
}
