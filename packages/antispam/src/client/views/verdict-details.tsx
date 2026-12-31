import { useMutation, useQuery } from "@tanstack/react-query";
import { FlagIcon, SendIcon, TagIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import {
  Banner,
  Button,
  Chip,
  DescriptionList,
  ExactTime,
  Select,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import {
  LABEL_VERDICT_OPTIONS,
  LabelVerdictSchema,
  errorMessage,
  isReportableVerdict,
  type LabelVerdictValue,
  type VerdictItem,
} from "@shepherdjerred/antispam/client/format.ts";
import { useTRPC } from "@shepherdjerred/antispam/client/trpc.ts";

const ApplyActionSchema = z.enum(["none", "mark_native_spam", "rescue_inbox"]);
type ApplyAction = z.infer<typeof ApplyActionSchema>;

const APPLY_ACTION_OPTIONS: readonly PickerOption[] = [
  { value: "none", label: "Label only (corpus)" },
  { value: "mark_native_spam", label: "Label & mark Native Spam" },
  { value: "rescue_inbox", label: "Label & rescue to Inbox" },
];

function AbuseReportPanel({
  row,
  onNotice,
}: {
  readonly row: VerdictItem;
  readonly onNotice: (severity: "ok" | "error", text: string) => void;
}): React.JSX.Element {
  const trpc = useTRPC();
  const [previewEnabled, setPreviewEnabled] = useState(false);

  const previewQuery = useQuery({
    ...trpc.verdicts.previewAbuseReport.queryOptions({ id: row.id }),
    enabled: previewEnabled,
  });

  const reportMutation = useMutation(
    trpc.verdicts.reportAbuse.mutationOptions({
      onSuccess: async (reports) => {
        const sent = reports.filter((r) => r.status === "sent").length;
        onNotice(
          sent > 0 ? "ok" : "error",
          sent > 0
            ? `Dispatched ${String(sent)} abuse report(s) for ${row.fromAddress}.`
            : `Abuse report failed: ${reports.map((r) => r.error ?? r.status).join("; ")}`,
        );
        await previewQuery.refetch();
      },
      onError: (error) => {
        onNotice("error", `Abuse report failed: ${errorMessage(error)}`);
      },
    }),
  );

  const preview = previewQuery.data;
  const eligibleChannels =
    preview?.channels.filter((c) => c.eligible).map((c) => c.channel) ?? [];

  return (
    <div className="antispam-detail-section">
      <div className="antispam-inline-row">
        <span className="ui-strong">External abuse reporting</span>
        {previewEnabled ? null : (
          <Button
            onClick={() => {
              setPreviewEnabled(true);
            }}
          >
            <FlagIcon aria-hidden="true" />
            Preview abuse report
          </Button>
        )}
      </div>

      {previewQuery.isFetching ? (
        <span className="ui-muted">Inspecting raw RFC 5322 headers…</span>
      ) : null}

      {previewQuery.isError ? (
        <Banner severity="error" role="status">
          Failed to preview abuse report: {errorMessage(previewQuery.error)}
        </Banner>
      ) : null}

      {preview === undefined ? null : (
        <div className="antispam-cell-stack">
          {preview.forensics === null ? null : (
            <div className="ui-chips">
              <Chip
                label="Origin IP"
                value={preview.forensics.originatingIp ?? "None"}
              />
              <Chip
                label="ESP"
                value={preview.forensics.esp?.name ?? "None detected"}
              />
            </div>
          )}
          <ul className="antispam-indicator-list">
            {preview.channels.map((ch) => (
              <li key={ch.channel}>
                <span className="ui-strong">{ch.label}</span>
                {ch.recipient === null ? "" : ` (${ch.recipient})`}: {ch.reason}
              </li>
            ))}
          </ul>
          {eligibleChannels.length > 0 ? (
            <div className="antispam-inline-row">
              <Button
                variant="danger"
                disabled={reportMutation.isPending}
                onClick={() => {
                  reportMutation.mutate({
                    id: row.id,
                    channels: eligibleChannels,
                  });
                }}
              >
                <SendIcon aria-hidden="true" />
                {reportMutation.isPending
                  ? "Sending…"
                  : `Send to ${String(eligibleChannels.length)} eligible channel(s)`}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function VerdictDetails({
  row,
  onLabel,
  onNotice,
  isBusy,
}: {
  readonly row: VerdictItem;
  readonly onLabel: (input: {
    readonly id: string;
    readonly trueVerdict: LabelVerdictValue;
    readonly applyAction: ApplyAction;
  }) => void;
  readonly onNotice: (severity: "ok" | "error", text: string) => void;
  readonly isBusy: boolean;
}): React.JSX.Element {
  const [selectedLabel, setSelectedLabel] = useState<LabelVerdictValue>(
    row.verdict,
  );
  const [applyAction, setApplyAction] = useState<ApplyAction>("none");

  return (
    <div className="antispam-detail-box">
      <p className="antispam-reason-full">{row.reason}</p>

      {row.pitchIndicators.length === 0 ? null : (
        <div>
          <span className="ui-strong">Detection signals</span>
          <ul className="antispam-indicator-list">
            {row.pitchIndicators.map((indicator) => (
              <li key={indicator}>{indicator}</li>
            ))}
          </ul>
        </div>
      )}

      <DescriptionList
        label="Verdict details"
        items={[
          { label: "Stage", value: row.stage, mono: true },
          { label: "Model", value: row.modelId ?? "None", mono: true },
          { label: "Category", value: row.category },
          {
            label: "Target folder",
            value: row.targetFolder ?? "—",
            mono: true,
          },
          { label: "Auth summary", value: row.authSummary ?? "—", mono: true },
          {
            label: "Obfuscation flags",
            value:
              row.obfuscationFlags.length === 0
                ? "None"
                : row.obfuscationFlags.join(", "),
            mono: true,
          },
          {
            label: "Classified at",
            value: <ExactTime value={row.createdAt} />,
          },
        ]}
      />

      {row.excerptText === null || row.excerptText === "" ? null : (
        <p className="antispam-excerpt">{row.excerptText}</p>
      )}

      <div className="antispam-detail-section">
        <span className="ui-strong">Training corpus label</span>
        <div className="antispam-inline-row">
          <Select
            label="Ground-truth label"
            value={selectedLabel}
            options={LABEL_VERDICT_OPTIONS}
            disabled={isBusy}
            onValueChange={(next) => {
              setSelectedLabel(LabelVerdictSchema.parse(next));
            }}
          />
          <Select
            label="Mailbox action"
            value={applyAction}
            options={APPLY_ACTION_OPTIONS}
            disabled={isBusy}
            onValueChange={(next) => {
              setApplyAction(ApplyActionSchema.parse(next));
            }}
          />
          <Button
            variant="primary"
            disabled={isBusy}
            onClick={() => {
              onLabel({
                id: row.id,
                trueVerdict: selectedLabel,
                applyAction,
              });
            }}
          >
            <TagIcon aria-hidden="true" />
            Save label
          </Button>
        </div>
      </div>

      {isReportableVerdict(row.verdict) ? (
        <AbuseReportPanel row={row} onNotice={onNotice} />
      ) : null}
    </div>
  );
}
