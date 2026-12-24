import { Button, CopyButton } from "@shepherdjerred/console-ui";

/** A new secret, until the operator says it is saved. */
export function SecretBox({
  secret,
  note,
  onDone,
}: {
  readonly secret: string;
  readonly note?: string;
  readonly onDone: () => void;
}): React.JSX.Element {
  return (
    <section className="llm-secret-box" aria-label="New secret">
      <strong role="status">
        Copy this secret now. It is shown only once; if it is lost, rotate the
        key.
      </strong>
      <code className="llm-secret">{secret}</code>
      {note === undefined ? null : <p className="llm-muted">{note}</p>}
      <div className="llm-detail-actions">
        <CopyButton text={secret} label="Copy secret" variant="text" />
        <Button onClick={onDone}>I have saved it</Button>
      </div>
    </section>
  );
}
