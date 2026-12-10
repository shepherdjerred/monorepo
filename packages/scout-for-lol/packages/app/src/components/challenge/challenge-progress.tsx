import type { ChallengeProgress as ChallengeProgressValue } from "@scout-for-lol/data";
import { Badge } from "@scout-for-lol/design-system/components/badge";
import {
  ChallengeChampionCoverage,
  championCoverageFromDistinct,
} from "#src/components/challenge/challenge-champion-coverage.tsx";

function progressSignature(progress: ChallengeProgressValue): string {
  if (progress.kind === "boolean") {
    return `boolean:${progress.operator}:[${progress.children.map(progressSignature).join(",")}]`;
  }
  if (progress.kind === "distinct") {
    const labels = [...progress.covered, ...progress.missing]
      .map((item) => item.label)
      .join(",");
    return `distinct:${String(progress.target)}:${labels}`;
  }
  return `scalar:${progress.reducer}:${String(progress.target)}`;
}

function keyedChildren(
  children: ChallengeProgressValue[],
): { key: string; child: ChallengeProgressValue }[] {
  const seen = new Map<string, number>();
  return children.map((child) => {
    const base = progressSignature(child);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: count === 1 ? base : `${base}#${String(count)}`, child };
  });
}

export function ChallengeProgress(props: { progress: ChallengeProgressValue }) {
  const progress = props.progress;
  if (progress.kind === "boolean") {
    return (
      <div className="space-y-3">
        <p className="text-sm font-medium">
          {progress.operator === "all"
            ? "Complete every goal"
            : "Complete any goal"}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {keyedChildren(progress.children).map(({ key, child }) => (
            <div className="rounded-md border p-3" key={key}>
              <ChallengeProgress progress={child} />
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (progress.kind === "distinct") {
    const champions = championCoverageFromDistinct(progress);
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="font-medium">Progress</span>
          <Badge variant={progress.completed ? "default" : "outline"}>
            {progress.current.toString()} / {progress.target.toString()}
          </Badge>
        </div>
        {champions === null ? (
          progress.missing.length > 0 ? (
            <p className="text-sm text-scout-subtle">
              Missing: {progress.missing.map((value) => value.label).join(", ")}
            </p>
          ) : (
            <p className="text-sm text-scout-success">Complete</p>
          )
        ) : (
          <ChallengeChampionCoverage entries={champions} />
        )}
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="font-medium">
        {progress.reducer.replaceAll("_", " ")}
      </span>
      <Badge variant={progress.completed ? "default" : "outline"}>
        {progress.current.toString()} / {progress.target.toString()}
      </Badge>
    </div>
  );
}
