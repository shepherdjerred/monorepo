import { useId, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ApiError,
  queryClient,
  readApi,
  STALE_TIME,
  writeApi,
} from "#client/api.ts";
import { useUser } from "#client/shell/user.ts";
import {
  GuideKindSchema,
  GuideOverridesSchema,
  QUALITY_GUIDE_VARIANTS,
  QualityGuideVariantSchema,
  type QualityGuideApply,
  type QualityGuideKind,
  type QualityGuideVariant,
} from "#shared/quality-guide/contract.ts";
import {
  QualityGuideApplyResultSchema,
  QualityGuideFormatCatalogSchema,
  QualityGuidePreviewResultSchema,
  QualityGuideStatusSchema,
} from "#shared/quality-guide/view.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { LoadError } from "#client/ui/feedback.tsx";
import { ChoiceField, SelectField } from "#client/ui/forms/field.tsx";
import { Form } from "#client/ui/forms/form.tsx";
import { Panel, SkeletonRows } from "#client/ui/panel.tsx";
import { FormatOverridePicker } from "./format-picker.tsx";
import {
  buildApplyPayload,
  overrideRows,
  overridesFrom,
} from "./guide-helpers.ts";
import { GuideProfiles } from "./guide-profiles.tsx";
import { GuideResultCallouts } from "./guide-result.tsx";
import type { ScoreRow } from "./profile-model.ts";
import styles from "./quality.module.css";

const cx = classNames(styles);

function useQualityGuideReads() {
  const profiles = useQuery({
    queryKey: ["quality-guide"],
    queryFn: () => readApi("/admin/quality-guide", QualityGuideStatusSchema),
    staleTime: STALE_TIME.reference,
  });
  const formatCatalog = useQuery({
    queryKey: ["quality-guide-formats"],
    queryFn: () =>
      readApi("/admin/quality-guide/formats", QualityGuideFormatCatalogSchema),
    staleTime: STALE_TIME.reference,
  });
  return { profiles, formatCatalog };
}

/** The living-room profiles, which follow the published quality guide. */
export function GuideSection() {
  const user = useUser();
  const formHeadingId = useId();
  const { profiles, formatCatalog } = useQualityGuideReads();
  const [kind, setKind] = useState<QualityGuideKind>("movie");
  const [variant, setVariant] = useState<QualityGuideVariant>("trash");
  const [profileId, setProfileId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<readonly ScoreRow[]>([]);
  const pending = useRef<QualityGuideApply | null>(null);
  const preview = useMutation({
    mutationFn: async () =>
      writeApi({
        actorId: user.id,
        path: "/admin/quality-guide/preview",
        body: {
          kind,
          variant,
          scoreOverrides: GuideOverridesSchema.parse(overridesFrom(overrides)),
        },
        schema: QualityGuidePreviewResultSchema,
      }),
  });
  const apply = useMutation({
    mutationFn: async () => {
      pending.current ??= buildApplyPayload(
        preview.data,
        profiles.data,
        profileId,
      );
      return writeApi({
        actorId: user.id,
        path: "/admin/quality-guide/apply",
        body: pending.current,
        schema: QualityGuideApplyResultSchema,
      });
    },
    onSuccess: async () => {
      pending.current = null;
      preview.reset();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["quality-guide"] }),
        queryClient.invalidateQueries({ queryKey: ["profiles"] }),
      ]);
    },
    onError: (error) => {
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500
      )
        pending.current = null;
    },
  });
  const locked =
    preview.isPending || apply.isPending || pending.current !== null;
  function resetReview() {
    preview.reset();
    apply.reset();
  }
  return (
    <Panel
      id="quality-guide"
      title="Living-room guide"
      description={
        <>
          <p>
            Profiles tuned for the living room: a Samsung QN90B, an Apple TV 4K
            running Infuse, and a Sonos Arc. They prefer HDR10 and HDR10+ with
            Dolby Digital Plus Atmos, and count lossless audio as neither better
            nor worse. A title in another language keeps its original audio and
            needs English captions.
          </p>
          <p>
            The guide’s rules are refreshed every day. An update that is not
            valid is ignored and the profile from before stays. A download
            already under way finishes under the rules it started with.
          </p>
        </>
      }
    >
      {profiles.isPending && (
        <SkeletonRows label="Loading living-room profiles" rows={2} />
      )}
      {profiles.error !== null && (
        <LoadError
          what="Living-room profiles"
          error={profiles.error}
          retry={() => {
            void profiles.refetch();
          }}
        />
      )}
      {profiles.data !== undefined && (
        <GuideProfiles profiles={profiles.data} />
      )}
      <h3 id={formHeadingId}>Review the current guide</h3>
      <Form
        labelledBy={formHeadingId}
        validate={() => {
          const seen = new Set<string>();
          const problems: Record<string, string> = {};
          for (const row of overrides) {
            if (seen.has(row.key)) {
              problems[`overrides.${row.id}.key`] = "This is already listed.";
            }
            seen.add(row.key);
          }
          return problems;
        }}
        onSubmit={() => {
          preview.mutate();
        }}
      >
        <fieldset className={cx("plain")} disabled={locked}>
          <legend className="sr-only">What to review</legend>
          <ChoiceField
            legend="For"
            name="kind"
            value={kind}
            onChange={(value) => {
              setKind(GuideKindSchema.parse(value));
              setProfileId(null);
              setOverrides([]);
              resetReview();
            }}
            options={[
              { value: "movie", label: "Movies" },
              { value: "series", label: "TV" },
            ]}
          />
          <ChoiceField
            legend="Quality profile"
            name="variant"
            value={variant}
            onChange={(value) => {
              setVariant(QualityGuideVariantSchema.parse(value));
              setProfileId(null);
              setOverrides([]);
              resetReview();
            }}
            options={QualityGuideVariantSchema.options.map((value) => ({
              value,
              label: QUALITY_GUIDE_VARIANTS[value].label,
            }))}
          />
          <SelectField
            label="Profile to update"
            name="profile"
            value={profileId ?? ""}
            onChange={(event) => {
              const selected = event.target.value;
              setProfileId(selected === "" ? null : selected);
              setOverrides(
                overrideRows(
                  profiles.data?.find((entry) => entry.id === selected)
                    ?.scoreOverrides ?? {},
                ),
              );
              resetReview();
            }}
            width="medium"
          >
            <option value="">Create this profile</option>
            {profiles.data
              ?.filter(
                (entry) => entry.kind === kind && entry.variant === variant,
              )
              .map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name} (version {entry.version})
                </option>
              ))}
          </SelectField>
          <FormatOverridePicker
            formats={formatCatalog.data?.[kind] ?? []}
            loading={formatCatalog.isPending}
            rows={overrides}
            onChange={(rows) => {
              setOverrides(rows);
              resetReview();
            }}
          />
        </fieldset>
        <div>
          <Button
            type="submit"
            variant="primary"
            busy={preview.isPending}
            disabled={locked}
          >
            {preview.isPending ? "Loading the guide…" : "Preview current guide"}
          </Button>
        </div>
      </Form>
      <GuideResultCallouts
        previewError={preview.error}
        previewData={preview.data}
        applyPending={apply.isPending}
        applyError={apply.error}
        applySuccess={apply.isSuccess}
        hasSavedApplication={pending.current !== null}
        onApply={() => {
          apply.mutate();
        }}
      />
    </Panel>
  );
}
