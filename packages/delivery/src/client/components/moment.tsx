import {
  Duration,
  ExactTime,
  RelativeTime,
  useNow,
  type ExactTimeProps,
} from "@shepherdjerred/console-ui";

/**
 * How long something has run, with what an unfinished span measures in front
 * of it, such as "awaiting approval for 3m".
 */
export function Elapsed({
  start,
  end,
  ongoing = "running",
}: {
  start: string;
  end: string | null;
  /** What an unfinished span measures, such as "awaiting approval for". */
  ongoing?: string;
}) {
  return (
    <span>
      {end === null ? `${ongoing} ` : ""}
      <Duration start={start} {...(end === null ? {} : { end })} />
    </span>
  );
}

/**
 * A moment people act on by its date (an expiry, a creation stamp). One still
 * ahead also says how far off it is.
 */
export function Deadline(props: ExactTimeProps) {
  const now = useNow();
  const ahead = new Date(props.value).getTime() > now;
  return (
    <>
      <ExactTime {...props} />
      {ahead && (
        <span className="ui-muted">
          {" "}
          (<RelativeTime value={props.value} />)
        </span>
      )}
    </>
  );
}

/**
 * A moment where the order of nearby rows matters: its exact time to the
 * second beside how long ago it was, because a touch screen cannot hover a
 * title.
 */
export function ClockTime({ value }: { value: string }) {
  return (
    <>
      <ExactTime value={value} precision="second" />
      <span aria-hidden="true"> · </span>
      <RelativeTime value={value} />
    </>
  );
}
