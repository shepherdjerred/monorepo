import type {
  AccountBenefits,
  PerkSummary,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import type { BenefitEdits } from "./edits.tsx";
import { setupLabel } from "./summary.ts";

export function Preferences({ item, perk, edits }: Omit<Props, "today">) {
  function toggle(key: "confirmed" | "dismissed", on: boolean) {
    const current = item.settings[key] ?? [];
    edits.save({
      ...item.settings,
      [key]: on
        ? [...current, perk.id]
        : current.filter((id) => id !== perk.id),
    });
  }
  const hidden = item.settings.dismissed?.includes(perk.id) === true;
  return (
    <div className="benefit-stack">
      {(perk.enrollment === true || perk.id === "birthday") &&
      item.settings.enrollments?.[perk.id] === undefined ? (
        <label className="choice">
          <input
            type="checkbox"
            name="confirmed"
            disabled={edits.pending}
            checked={item.settings.confirmed?.includes(perk.id) === true}
            onChange={(e) => {
              toggle("confirmed", e.target.checked);
            }}
          />
          {setupLabel(perk.id)}
        </label>
      ) : null}
      <button
        type="button"
        className="button"
        disabled={edits.pending}
        onClick={() => {
          toggle("dismissed", !hidden);
        }}
      >
        {hidden ? "Show this benefit" : "Hide this benefit"}
      </button>
    </div>
  );
}

type Props = {
  readonly item: AccountBenefits;
  readonly perk: PerkSummary;
  readonly today: string;
  readonly edits: BenefitEdits;
};

export function Enrollment({ item, perk, today, edits }: Props) {
  if (perk.enrollment !== true) return null;
  const enrolled = item.settings.enrollments?.[perk.id];
  return (
    <form
      className="benefit-stack"
      method="post"
      aria-label="Enrollment"
      onSubmit={(e) => {
        e.preventDefault();
        const value = new FormData(e.currentTarget).get("enrolled");
        const enrollments = Object.fromEntries(
          Object.entries(item.settings.enrollments ?? {}).filter(
            ([key]) => key !== perk.id,
          ),
        );
        if (typeof value === "string" && value !== "")
          enrollments[perk.id] = value;
        edits.save({
          ...item.settings,
          enrollments,
          confirmed: item.settings.confirmed?.filter((id) => id !== perk.id),
        });
      }}
    >
      <p>Enrollment required. This only updates your records in Finance.</p>
      <label className="field">
        <span>Enrolled on (blank if unknown)</span>
        <input
          type="date"
          name="enrolled"
          max={today}
          defaultValue={enrolled}
        />
      </label>
      <button className="button" type="submit" disabled={edits.pending}>
        Save enrollment date
      </button>
    </form>
  );
}
