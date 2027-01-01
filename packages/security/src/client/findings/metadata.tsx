import {
  DescriptionList,
  Chip,
  RelativeTime,
} from "@shepherdjerred/console-ui";
import { CommitLink, TrackerIssueLink, ReproStatusChip } from "#client/ui.tsx";
import { actorLabel } from "#client/format.ts";
import type { FindingDetail } from "#shared/contract.ts";
export function FindingMetadata({
  finding,
  repoUrl,
}: {
  readonly finding: FindingDetail;
  readonly repoUrl?: string | null | undefined;
}) {
  return (
    <DescriptionList
      label="Finding metadata"
      items={[
        { label: "Identifier", value: finding.identifier, mono: true },
        { label: "Project", value: finding.projectSlug },
        {
          label: "Submodule",
          value: finding.submoduleName ?? "Project-wide",
        },
        { label: "Category", value: <Chip>{finding.category}</Chip> },
        {
          label: "CWE",
          value: finding.cwe === null ? "—" : <Chip>{finding.cwe}</Chip>,
          mono: finding.cwe !== null,
        },
        {
          label: "Reproduction",
          value: <ReproStatusChip status={finding.reproductionStatus} />,
        },
        {
          label: "Commit",
          value: <CommitLink commit={finding.commit} repoUrl={repoUrl} />,
          mono: true,
        },
        {
          label: "Tracker issue",
          value: <TrackerIssueLink issueKey={finding.trackerIssueKey} />,
          mono: finding.trackerIssueKey !== null,
        },
        {
          label: "Created",
          value: (
            <>
              <RelativeTime value={finding.createdAt} />
              {finding.createdBy === null
                ? null
                : ` by ${actorLabel(finding.createdBy)}`}
            </>
          ),
        },
        {
          label: "Updated",
          value: (
            <>
              <RelativeTime value={finding.updatedAt} />
              {finding.updatedBy === null
                ? null
                : ` by ${actorLabel(finding.updatedBy)}`}
            </>
          ),
        },
        ...(finding.impact.trim() === ""
          ? []
          : [{ label: "Impact", value: finding.impact, wide: true }]),
      ]}
    />
  );
}
