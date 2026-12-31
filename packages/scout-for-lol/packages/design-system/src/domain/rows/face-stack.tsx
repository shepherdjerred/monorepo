import { PersonInitial } from "#src/domain/profile/person-initial.tsx";
import { cn } from "#src/lib/cn.ts";

export type FaceStackPerson = {
  name: string;
  /** The signed-in viewer. */
  you?: boolean;
};

export type FaceStackProps = {
  people: readonly FaceStackPerson[];
  /** Everyone there is, when only some are in `people`. */
  total?: number;
  /** How many discs show before the rest become "+N". */
  max?: number;
  /** Replaces the spoken list of names. */
  label?: string;
  className?: string;
};

/** "A", "A and B", "A, B and 5 more". */
export function faceStackSummary(
  names: readonly string[],
  others: number,
): string {
  const parts = others > 0 ? [...names, `${String(others)} more`] : names;
  const last = parts.at(-1) ?? "";
  return parts.length < 2
    ? last
    : `${parts.slice(0, -1).join(", ")} and ${last}`;
}

/** Overlapping initials for a group, with a count for those left over. */
export function FaceStack({
  people,
  total = people.length,
  max = 4,
  label,
  className,
}: FaceStackProps) {
  if (total < people.length) {
    throw new Error(
      `FaceStack total ${String(total)} is less than its ${String(people.length)} people`,
    );
  }
  if (total === 0) return null;
  const shown = people.slice(0, max);
  const others = total - shown.length;
  return (
    <span
      className={cn("scout-face-stack", className)}
      role="img"
      aria-label={
        label ??
        faceStackSummary(
          shown.map((person) => person.name),
          others,
        )
      }
    >
      {shown.map((person, index) => (
        <PersonInitial
          key={`${person.name}-${String(index)}`}
          name={person.name}
          you={person.you ?? false}
          size="s"
        />
      ))}
      {others === 0 ? null : (
        <span className="scout-face-stack__more" aria-hidden="true">
          +{others}
        </span>
      )}
    </span>
  );
}
