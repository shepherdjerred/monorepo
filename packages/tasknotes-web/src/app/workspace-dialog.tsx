import type { SyncCommand, Task } from "@shepherdjerred/facet-protocol";
import { useEffect, useId, useRef, type ReactNode } from "react";

export function WorkspaceDialog(props: {
  title: string;
  className?: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={props.className}
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === ref.current) {
          props.onDismiss();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        props.onDismiss();
      }}
    >
      <div className="sheet">
        <h2 id={titleId} className="visually-hidden">
          {props.title}
        </h2>
        {props.children}
      </div>
    </dialog>
  );
}

export function DecisionDialog(props: {
  title: string;
  detail: string;
  action: string;
  onDecision: () => void;
  onDismiss: () => void;
}) {
  return (
    <WorkspaceDialog
      title={props.title}
      className="decision-dialog"
      onDismiss={props.onDismiss}
    >
      <div className="confirmation">
        <h2>{props.title}</h2>
        <p>{props.detail}</p>
        <div className="actions">
          <button type="button" className="secondary" onClick={props.onDismiss}>
            Cancel
          </button>
          <button type="button" className="danger" onClick={props.onDecision}>
            {props.action}
          </button>
        </div>
      </div>
    </WorkspaceDialog>
  );
}

export function BoardDeleteDialog(props: {
  task: Task | null;
  onDismiss: () => void;
  onCommand: (command: SyncCommand) => Promise<boolean>;
}) {
  const { task, onDismiss, onCommand } = props;
  if (task === null) return null;
  return (
    <DecisionDialog
      title="Delete task?"
      detail={task.title}
      action="Delete task"
      onDismiss={onDismiss}
      onDecision={() => {
        onDismiss();
        void onCommand({ type: "TaskDelete", args: { id: task.id } });
      }}
    />
  );
}
