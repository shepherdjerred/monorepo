import type { QualityGuideVariant } from "#shared/quality-guide/contract.ts";
import { Button } from "#client/ui/button.tsx";
import { Callout } from "#client/ui/feedback.tsx";
import { formatCount } from "./guide-helpers.ts";
import { guideSizeTarget } from "./guide-profiles.tsx";

export function GuideResultCallouts({
  previewError,
  previewData,
  applyPending,
  applyError,
  applySuccess,
  hasSavedApplication,
  onApply,
}: {
  previewError: Error | null;
  previewData:
    | {
        name: string;
        variant: QualityGuideVariant;
        rules: {
          cutoffQuality: string;
          resolved?: { customFormats: readonly unknown[] } | undefined;
        };
      }
    | undefined;
  applyPending: boolean;
  applyError: Error | null;
  applySuccess: boolean;
  hasSavedApplication: boolean;
  onApply: () => void;
}) {
  return (
    <>
      {previewError !== null && (
        <Callout tone="danger">{previewError.message}</Callout>
      )}
      {previewData !== undefined && (
        <Callout
          title={previewData.name}
          action={
            <Button variant="primary" busy={applyPending} onClick={onApply}>
              {applyPending
                ? "Applying…"
                : hasSavedApplication
                  ? "Retry saved application"
                  : "Apply reviewed profile"}
            </Button>
          }
        >
          {formatCount(previewData.rules.resolved?.customFormats.length)},
          upgrading up to {previewData.rules.cutoffQuality}.{" "}
          {guideSizeTarget(previewData.variant)} Audio is checked before a title
          is published. A release whose listing does not name its language is
          only downloaded provisionally.
        </Callout>
      )}
      {applyError !== null && (
        <Callout tone="danger">{applyError.message}</Callout>
      )}
      {applySuccess && (
        <Callout tone="ok">
          Profile saved. To use it for new requests, make it the default in the
          list above. Files already in the library are left as they are.
        </Callout>
      )}
    </>
  );
}
