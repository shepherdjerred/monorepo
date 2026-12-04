import {
  ActorChip as SharedActorChip,
  Avatar as SharedAvatar,
  Banner,
} from "@shepherdjerred/console-ui";
import { priorities, priorityCode } from "#client/data/priority-display.ts";
import { PriorityGlyph } from "./icons.tsx";

const avatarUrl = (key: string) => `/avatars/${encodeURIComponent(key)}.svg`;

/**
 * An actor's picture, as console-ui's `Avatar`. `decorative` hides it from
 * assistive technology when the name is adjacent.
 */
export function Avatar({
  actor,
  decorative = false,
}: {
  actor: { key: string; name: string };
  decorative?: boolean;
}) {
  return (
    <SharedAvatar
      name={actor.name}
      src={avatarUrl(actor.key)}
      decorative={decorative}
    />
  );
}
export function Swatch({ color }: { color: string }) {
  return (
    <span className="swatch" style={{ background: color }} aria-hidden="true" />
  );
}
/** An actor as console-ui's `ActorChip`: picture, name and kind. */
export function ActorChip({
  actor,
}: {
  actor: { key: string; name: string; kind: string };
}) {
  return (
    <SharedActorChip
      name={actor.name}
      src={avatarUrl(actor.key)}
      kind={actor.kind}
    />
  );
}
export function Priority({
  value,
  compact = false,
}: {
  value: number;
  compact?: boolean;
}) {
  return (
    <span
      className={`priority priority-${String(value)}`}
      role="img"
      title={priorities[value]}
      aria-label={priorities[value]}
    >
      {compact ? priorityCode(value) : <PriorityGlyph value={value} />}
    </span>
  );
}
/** A failed request, as console-ui's error banner, announced at once. */
export function ErrorNotice({ error }: { error: unknown }) {
  return (
    <Banner severity="error" role="alert">
      {error instanceof Error ? error.message : "Something went wrong"}
    </Banner>
  );
}

export function TeamSelect({
  id,
  className,
  teams,
  value,
  onChange,
}: {
  id?: string;
  /** `ui-field-control` inside a console-ui `Field`. */
  className?: string;
  teams: readonly { id: string; key: string; name: string }[];
  value: string;
  onChange: (teamKey: string) => void;
}) {
  return (
    <select
      id={id}
      className={className}
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    >
      {teams.map((team) => (
        <option key={team.id} value={team.key}>
          {team.name} ({team.key})
        </option>
      ))}
    </select>
  );
}
