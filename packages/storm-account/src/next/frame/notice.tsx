import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";

export type Message = {
  readonly title: string;
  readonly text: string;
  /** Good news. Anything else interrupts a screen reader. */
  readonly good?: boolean;
};

export function Notice({
  message: { title, text, good = false },
  action,
}: {
  readonly message: Message;
  readonly action?: ReactNode;
}) {
  return (
    <div role={good ? "status" : "alert"}>
      <Panel>
        <div className="accountNotice">
          <div>
            <h2>{title}</h2>
            <p>{text}</p>
          </div>
          {action}
        </div>
      </Panel>
    </div>
  );
}
