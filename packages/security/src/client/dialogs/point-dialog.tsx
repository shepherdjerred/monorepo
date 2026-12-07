/**
 * Create / edit modal dialog for Attack-Surface Points.
 */
import { Field, Textarea } from "@shepherdjerred/console-ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  POINT_STATUSES,
  PointStatusSchema,
  SECURITY_LANES,
  SecurityLaneSchema,
  type ActorInput,
  type PointStatus,
  type SecurityLane,
  type SecurityPointSummary,
} from "#shared/contract.ts";
import { runSecurityMutation } from "#client/api.ts";
import { ModalFormDialog } from "#client/dialogs/dialog-shell.tsx";
import { laneLabel, POINT_STATUS_LABEL } from "#client/format.ts";
import { formText, parseOptionalInt } from "#client/ui.tsx";

export function PointFormDialog({
  open,
  onOpenChange,
  actor,
  projectSlug,
  submodules,
  initial,
  defaultSubmoduleSlug,
  defaultLane,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actor: ActorInput;
  readonly projectSlug: string;
  readonly submodules: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
  readonly initial?: SecurityPointSummary;
  readonly defaultSubmoduleSlug?: string;
  readonly defaultLane?: SecurityLane;
  readonly onSaved?: (point: SecurityPointSummary) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const editing = initial !== undefined;

  return (
    <ModalFormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={
        editing ? `Edit point: ${initial.title}` : "Add attack-surface point"
      }
      description="Map an entry point, trust boundary, access control, sink, or security config item."
      submitLabel={editing ? "Save point" : "Add point"}
      onSubmitForm={async (form) => {
        const submoduleSlug = (
          formText(form, "submoduleSlug") ??
          submodules[0]?.slug ??
          ""
        ).toLowerCase();
        const lane: SecurityLane = SecurityLaneSchema.parse(
          formText(form, "lane") ?? "entry_point",
        );
        const status: PointStatus = PointStatusSchema.parse(
          formText(form, "status") ?? "unverified",
        );
        const result = await runSecurityMutation(queryClient, "upsertPoints", {
          actor,
          projectSlug,
          points: [
            {
              submoduleSlug,
              ...(initial?.key === undefined ? {} : { key: initial.key }),
              lane,
              title: formText(form, "title") ?? "",
              filePath: formText(form, "filePath") ?? "",
              symbol: formText(form, "symbol") ?? null,
              lineStart: parseOptionalInt(formText(form, "lineStart")),
              lineEnd: parseOptionalInt(formText(form, "lineEnd")),
              status,
              verifiedCommit: formText(form, "verifiedCommit") ?? null,
              description: formText(form, "description") ?? "",
              notes: formText(form, "notes") ?? "",
            },
          ],
        });
        return result[0];
      }}
      onSuccess={(first) => {
        if (first !== undefined) onSaved?.(first);
      }}
    >
      <div className="sec-two-col">
        <Field label="Submodule">
          {(control) =>
            submodules.length > 0 ? (
              <select
                {...control}
                name="submoduleSlug"
                defaultValue={
                  initial?.submoduleSlug ??
                  defaultSubmoduleSlug ??
                  submodules[0]?.slug ??
                  ""
                }
              >
                {submodules.map((sub) => (
                  <option key={sub.slug} value={sub.slug}>
                    {sub.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                {...control}
                name="submoduleSlug"
                required
                placeholder="core-api"
              />
            )
          }
        </Field>
        <Field label="Lane">
          {(control) => (
            <select
              {...control}
              name="lane"
              defaultValue={initial?.lane ?? defaultLane ?? "entry_point"}
            >
              {SECURITY_LANES.map((lane) => (
                <option key={lane} value={lane}>
                  {laneLabel(lane)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field label="Title">
        {(control) => (
          <input
            {...control}
            name="title"
            required
            defaultValue={initial?.title ?? ""}
            placeholder="POST /api/webhooks/github signature check"
          />
        )}
      </Field>
      <div className="sec-two-col">
        <Field label="File path">
          {(control) => (
            <input
              {...control}
              name="filePath"
              required
              defaultValue={initial?.filePath ?? ""}
              placeholder="src/server/webhooks.ts"
            />
          )}
        </Field>
        <Field label="Symbol (optional)">
          {(control) => (
            <input
              {...control}
              name="symbol"
              defaultValue={initial?.symbol ?? ""}
              placeholder="verifyWebhookSignature"
            />
          )}
        </Field>
      </div>
      <div className="sec-two-col">
        <Field label="Line start">
          {(control) => (
            <input
              {...control}
              name="lineStart"
              type="number"
              min={1}
              defaultValue={
                initial?.lineStart === null || initial?.lineStart === undefined
                  ? ""
                  : String(initial.lineStart)
              }
            />
          )}
        </Field>
        <Field label="Line end">
          {(control) => (
            <input
              {...control}
              name="lineEnd"
              type="number"
              min={1}
              defaultValue={
                initial?.lineEnd === null || initial?.lineEnd === undefined
                  ? ""
                  : String(initial.lineEnd)
              }
            />
          )}
        </Field>
      </div>
      <div className="sec-two-col">
        <Field label="Status">
          {(control) => (
            <select
              {...control}
              name="status"
              defaultValue={initial?.status ?? "unverified"}
            >
              {POINT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {POINT_STATUS_LABEL[status]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Verified commit (optional)">
          {(control) => (
            <input
              {...control}
              name="verifiedCommit"
              defaultValue={initial?.verifiedCommit ?? ""}
              placeholder="a1b2c3d"
            />
          )}
        </Field>
      </div>
      <Field label="Description">
        {(control) => (
          <Textarea
            {...control}
            name="description"
            rows={2}
            defaultValue={initial?.description ?? ""}
          />
        )}
      </Field>
      <Field label="Audit notes">
        {(control) => (
          <Textarea
            {...control}
            name="notes"
            rows={3}
            defaultValue={initial?.notes ?? ""}
          />
        )}
      </Field>
    </ModalFormDialog>
  );
}
