/**
 * The share-link row: a readonly, select-on-focus input plus a one-line ack.
 * The app has no toast; the hint is the acknowledgement.
 */
export function ExploreShareRow(props: { shareLink: string; copied: boolean }) {
  return (
    <div className="space-y-1.5 pl-[2.625rem] sm:pl-14">
      <label className="flex items-center gap-2 text-sm text-scout-subtle">
        Share link
        <input
          name="shareLink"
          readOnly
          value={props.shareLink}
          onFocus={(event) => {
            event.target.select();
          }}
          className="min-w-0 flex-1 rounded-[var(--scout-radius-pill)] border-0 bg-[var(--scout-surface-inset)] px-4 py-2 font-mono text-sm"
        />
      </label>
      <p className="text-sm text-scout-subtle" role="status">
        {props.copied ? "Link copied" : "Couldn't copy. Copy it from here."}
      </p>
    </div>
  );
}
