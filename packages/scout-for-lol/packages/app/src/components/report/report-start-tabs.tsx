import type {
  DiscordChannelId,
  DiscordGuildId,
  ReportIdSchema,
} from "@scout-for-lol/data";
import { Link, useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@scout-for-lol/design-system/components/button";
import { FormActions } from "@scout-for-lol/design-system/components/forms/field";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@scout-for-lol/design-system/components/tabs";
import {
  recordFormTitle,
  recordSubmitLabel,
} from "#src/components/edit-record-query-state.tsx";
import type { ReportFormState } from "#src/components/report/report-form-fields.tsx";
import { ReportCommonPresets } from "#src/components/report/report-common-presets.tsx";
import { ReportAiEditor } from "#src/components/report/report-ai-editor.tsx";
import { ReportDataExplorer } from "#src/components/report/report-data-explorer.tsx";
import {
  FormPendingStatus,
  ServerFormError,
} from "#src/components/semantic-form.tsx";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

export function previewTitle(title: string): string {
  return title === "" ? "Preview" : title;
}

export function queryEditorDisclosure(isEdit: boolean, entryMethod: string) {
  return isEdit || entryMethod === "query" ? "expanded" : "collapsed";
}

export function resolveEntryMethod(
  debugEnabled: boolean,
  entryMethod: string,
): string {
  return !debugEnabled && entryMethod === "query" ? "preset" : entryMethod;
}

export function reportQueryHelpProps(
  debugEnabled: boolean,
  guildId: DiscordGuildId,
): { queryHelpHref?: string } {
  return debugEnabled ? { queryHelpHref: `/g/${guildId}/reports/help` } : {};
}

export function initialChannelToSync(
  isEdit: boolean,
  firstChannelId: DiscordChannelId | undefined,
  currentChannelId: string,
): DiscordChannelId | undefined {
  if (isEdit || firstChannelId === undefined || currentChannelId !== "") {
    return undefined;
  }
  return firstChannelId;
}

export function appendQueryIdentifier(
  current: string,
  identifier: string,
): string {
  return current.trim().length === 0 ? identifier : `${current} ${identifier}`;
}

export function useReportSaveMutations(options: {
  guildId: DiscordGuildId;
  reportId: ReturnType<typeof ReportIdSchema.parse>;
  onBeforeNavigate: () => void;
  onError: (message: string) => void;
}) {
  const { guildId, reportId, onBeforeNavigate, onError } = options;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const createMutation = useMutation(
    trpc.report.create.mutationOptions({
      meta: analyticsMeta("report_created"),
      onSuccess: (created) => {
        onBeforeNavigate();
        // The reports list carries a long staleTime, so invalidate it before
        // navigating — otherwise the newly created report is absent from the
        // list for up to STALE_TIME_SLOW_LIST.
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.pathKey(),
        });
        void navigate(`/g/${guildId}/reports/${created.id.toString()}`);
      },
      onError: (err) => {
        onError(err.message);
      },
    }),
  );
  const updateMutation = useMutation(
    trpc.report.update.mutationOptions({
      meta: analyticsMeta("report_updated"),
      onSuccess: () => {
        onBeforeNavigate();
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.pathKey(),
        });
        void navigate(`/g/${guildId}/reports/${reportId.toString()}`);
      },
      onError: (err) => {
        onError(err.message);
      },
    }),
  );

  return { createMutation, updateMutation };
}

export function ReportFormHeader(props: {
  guildId: DiscordGuildId;
  isEdit: boolean;
}) {
  return (
    <div className="flex items-center justify-between">
      <h2 className="text-xl font-semibold tracking-tight">
        {recordFormTitle("report", props.isEdit)}
      </h2>
      <Button asChild variant="outline" size="sm">
        <Link to={`/g/${props.guildId}/reports`}>Back</Link>
      </Button>
    </div>
  );
}

export function ReportFormFooter(props: {
  guildId: DiscordGuildId;
  isEdit: boolean;
  pending: boolean;
  canSubmit: boolean;
  error: string | null;
}) {
  return (
    <>
      <ServerFormError error={props.error} />
      <FormPendingStatus pending={props.pending}>
        Saving report…
      </FormPendingStatus>

      <FormActions>
        <Button asChild variant="outline" type="button">
          <Link to={`/g/${props.guildId}/reports`}>Cancel</Link>
        </Button>
        <Button type="reset" variant="ghost" disabled={props.pending}>
          Reset
        </Button>
        <Button type="submit" disabled={props.pending || !props.canSubmit}>
          {recordSubmitLabel(props.pending, props.isEdit)}
        </Button>
      </FormActions>
    </>
  );
}

export function ReportStartTabs(props: {
  guildId: DiscordGuildId;
  activeEntryMethod: string;
  debugEnabled: boolean;
  selectedPresetId: string | null;
  appliedNotice: string | null;
  state: ReportFormState;
  onEntryMethodChange: (value: string) => void;
  onUsePreset: (preset: {
    id: string;
    title: string;
    description: string;
    query: string;
  }) => void;
  onApplyDraft: (draft: {
    title: string;
    description: string;
    queryText: string;
  }) => void;
}) {
  return (
    <>
      <Tabs
        value={props.activeEntryMethod}
        onValueChange={props.onEntryMethodChange}
      >
        <TabsList
          aria-label="Start a report"
          className="flex h-auto flex-wrap justify-start"
        >
          <TabsTrigger value="preset">Use a preset</TabsTrigger>
          <TabsTrigger value="describe">Describe a report</TabsTrigger>
          {props.debugEnabled && (
            <TabsTrigger value="query">Write a query</TabsTrigger>
          )}
        </TabsList>
        <TabsContent
          value="preset"
          className="max-h-80 overflow-y-auto rounded-lg focus-visible:outline-2"
        >
          <ReportCommonPresets
            selectedPresetId={props.selectedPresetId}
            onUsePreset={props.onUsePreset}
          />
        </TabsContent>
        <TabsContent value="describe">
          <ReportAiEditor
            guildId={props.guildId}
            state={props.state}
            showQuery={props.debugEnabled}
            onApplyDraft={props.onApplyDraft}
          />
        </TabsContent>
        {props.debugEnabled && <TabsContent value="query" />}
      </Tabs>

      {props.appliedNotice !== null && (
        <p role="status" className="text-sm text-scout-subtle">
          {props.appliedNotice}
        </p>
      )}
    </>
  );
}

export function ReportQueryReference(props: {
  guildId: DiscordGuildId;
  onInsertIdentifier: (identifier: string) => void;
}) {
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">
        Query reference
      </summary>
      <ReportDataExplorer
        guildId={props.guildId}
        onInsertIdentifier={props.onInsertIdentifier}
      />
    </details>
  );
}
