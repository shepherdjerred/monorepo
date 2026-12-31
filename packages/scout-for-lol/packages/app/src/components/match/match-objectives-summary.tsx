type MatchObjectives = {
  turrets: number;
  inhibitors: number;
  barons: number;
  dragons: number;
};

function counted(count: number, unit: string): string {
  return `${count.toString()} ${unit}${count === 1 ? "" : "s"}`;
}

export function MatchObjectivesSummary(props: {
  objectives: MatchObjectives | null;
}) {
  const { objectives } = props;
  // A record that states no team objectives says so rather than showing zeros.
  if (objectives === null) return <>Team objectives not recorded</>;
  return (
    <>
      {[
        counted(objectives.turrets, "turret"),
        counted(objectives.inhibitors, "inhibitor"),
        counted(objectives.dragons, "dragon"),
        counted(objectives.barons, "baron"),
      ].join(" · ")}
    </>
  );
}

/** Beside a team's name. */
export function TeamResult(props: { win: boolean }) {
  return (
    <span className="font-normal text-scout-subtle">
      {props.win ? "Victory" : "Defeat"}
    </span>
  );
}
