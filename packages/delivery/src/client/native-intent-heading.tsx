import { Status } from "#client/components/status.tsx";

export function NativeIntentHeading({
  intent,
}: {
  intent: {
    id: string;
    status: string;
    reason: string;
    message: string | null;
  };
}) {
  return (
    <>
      <p className="intent-head">
        <strong className="mono">{intent.id}</strong>
        <Status value={intent.status} />
      </p>
      <p>{intent.reason}</p>
      {intent.message !== null && <p>{intent.message}</p>}
    </>
  );
}
