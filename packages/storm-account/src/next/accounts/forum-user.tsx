/**
 * Which forum user this is about, on a line of its own. They chose the name, so
 * it comes last, where it cannot pass for our words, and cannot reorder them.
 * Nobody else can have the number.
 */
export function ForumUser({
  name,
  number,
}: {
  readonly name: string;
  readonly number: string;
}) {
  return (
    <p className="accountForumUser">
      <span>Forum member number {number}:</span> <bdi>{name}</bdi>
    </p>
  );
}
