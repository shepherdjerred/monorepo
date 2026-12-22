import { useId, useState, type SyntheticEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { SearchIcon } from "lucide-react";
import { CommandResultSchema } from "#shared/api.ts";
import {
  MAX_MANUAL_SUBTITLE_BYTES,
  SubtitleTargetListSchema,
  type ManualSubtitle,
  type SubtitleTarget,
} from "#shared/admin.ts";
import { ReplaceSubtitleResponseSchema } from "#shared/subtitles/replace.ts";
import { ApiError, queryClient, readApi, writeApi } from "#client/api.ts";
import { PageTitle } from "#client/components.tsx";
import { useUser } from "#client/shell/user.ts";
import { submitSubtitleUpload } from "#client/subtitle-upload.ts";
import { Button } from "#client/ui/button.tsx";
import { LoadError } from "#client/ui/feedback.tsx";
import {
  CheckboxField,
  ChoiceField,
  SelectField,
  TextAreaField,
  TextField,
} from "#client/ui/forms/field.tsx";
import { FieldRow, Form, FormFooter } from "#client/ui/forms/form.tsx";
import { EmptyNote, Panel, SkeletonRows } from "#client/ui/panel.tsx";

const SUBTITLE_FILE = /\.(?:srt|ass|ssa|vtt)$/iu;

function fileProblems(form: HTMLFormElement): Record<string, string> {
  const file = new FormData(form).get("subtitle");
  if (!(file instanceof File) || file.name === "") return {};
  if (!SUBTITLE_FILE.test(file.name)) {
    return { subtitle: "Choose an SRT, ASS, SSA, or WebVTT file." };
  }
  if (file.size === 0) return { subtitle: "This file is empty." };
  return file.size > MAX_MANUAL_SUBTITLE_BYTES
    ? { subtitle: "Choose a file no larger than 8 MiB." }
    : {};
}

function ReplaceSidecars({
  target,
  actorId,
}: {
  target: SubtitleTarget;
  actorId: string;
}) {
  const mediaId = target.mediaIds?.[0];
  const installed = target.subtitles.filter(
    (item) => item.state === "installed" && item.storageKind === "sidecar",
  );
  const replace = useMutation({
    mutationFn: async (input: { language: string; forced: boolean }) => {
      if (mediaId === undefined) throw new Error("No media target available.");
      return writeApi({
        actorId,
        path: `/media/${encodeURIComponent(mediaId)}/subtitles/replace`,
        body: input,
        schema: ReplaceSubtitleResponseSchema,
      });
    },
    onSuccess: async () =>
      queryClient.invalidateQueries({ queryKey: ["subtitle-targets"] }),
  });

  if (mediaId === undefined || installed.length === 0) return null;

  return (
    <div>
      {installed.map((subtitle) => (
        <FieldRow key={subtitle.id}>
          <span>{subtitle.filename ?? subtitle.language}</span>
          <Button
            type="button"
            disabled={replace.isPending}
            onClick={() => {
              replace.mutate({
                language: subtitle.language,
                forced: subtitle.forced ?? false,
              });
            }}
          >
            Replace subtitle
          </Button>
        </FieldRow>
      ))}
      {replace.isSuccess && (
        <p role="status">Subtitle replacement queued for re-acquisition.</p>
      )}
      {replace.error !== null && <p role="alert">{replace.error.message}</p>}
    </div>
  );
}

function UploadForm({
  targets,
  headingId,
}: {
  targets: SubtitleTarget[];
  headingId: string;
}) {
  const user = useUser();
  const [assetId, setAssetId] = useState("");
  const [unsent, setUnsent] = useState<Error | null>(null);
  const target = targets.find((item) => item.assetId === assetId);
  const upload = useMutation({
    mutationFn: async (input: ManualSubtitle) =>
      writeApi({
        actorId: user.id,
        path: "/admin/subtitles",
        body: input,
        schema: CommandResultSchema,
      }),
    onSuccess: async () =>
      queryClient.invalidateQueries({ queryKey: ["subtitle-targets"] }),
  });
  async function submit(form: HTMLFormElement) {
    setUnsent(null);
    try {
      if (target === undefined) throw new Error("No video is selected");
      await submitSubtitleUpload(
        { actorId: user.id, form: new FormData(form), target },
        upload.mutateAsync,
      );
      form.reset();
      setAssetId("");
    } catch (error) {
      if (error instanceof ApiError) return;
      setUnsent(
        new Error(
          "The file was not sent. Check the video, the file, and the confirmation.",
        ),
      );
    }
  }
  return (
    <>
      <Form
        labelledBy={headingId}
        validate={fileProblems}
        onSubmit={(form) => {
          void submit(form);
        }}
      >
        <SelectField
          label="Video file"
          description="Choose the exact file. A title can have more than one."
          name="assetId"
          required
          requiredMessage="Choose the video this subtitle is for."
          value={assetId}
          onChange={(event) => {
            setAssetId(event.target.value);
          }}
        >
          <option value="" disabled>
            Choose a video
          </option>
          {targets.map((item) => (
            <option key={item.assetId} value={item.assetId}>
              {item.titles.join(" / ")}: {item.filename} (version {item.version}
              )
            </option>
          ))}
        </SelectField>
        <ChoiceField
          legend="Language"
          name="language"
          defaultValue="en"
          options={[
            { value: "en", label: "English" },
            { value: "zh-Hans", label: "Simplified Chinese" },
          ]}
        />
        <CheckboxField
          label="Forced subtitles"
          description="Only the lines that are not in the main spoken language."
          name="forced"
        />
        <ChoiceField
          legend="Captions for the deaf and hard of hearing"
          description="If you are not sure, this file cannot satisfy a request that asks for these captions or asks to leave them out."
          name="hearingImpaired"
          defaultValue="unknown"
          options={[
            { value: "unknown", label: "Not sure" },
            { value: "no", label: "Not included" },
            { value: "yes", label: "Included" },
          ]}
        />
        <TextField
          label="Subtitle file"
          description="SRT, ASS, SSA, or WebVTT, up to 8 MiB."
          name="subtitle"
          type="file"
          accept=".srt,.ass,.ssa,.vtt"
          required
          requiredMessage="Choose the subtitle file."
        />
        <SelectField label="Text encoding" name="encoding">
          <option value="bom">UTF-8, or Unicode with a BOM</option>
          <option value="gb18030">GB18030, confirmed by the source</option>
          <option value="utf-16le">UTF-16, little endian</option>
          <option value="utf-16be">UTF-16, big endian</option>
        </SelectField>
        <TextAreaField
          label="Where it comes from and how it matches"
          description="The translator or source, and the release this subtitle was timed for."
          name="description"
          rows={3}
          maxLength={2000}
          required
          requiredMessage="Say where this subtitle comes from."
        />
        <CheckboxField
          label="I checked that this subtitle matches the chosen video file and episode"
          name="confirmed"
          required
          requiredMessage="Confirm the match before sending the file."
        />
        <FormFooter
          submitLabel="Check and add subtitle"
          pendingLabel="Sending…"
          pending={upload.isPending}
          error={unsent ?? upload.error}
          saved={
            upload.isSuccess
              ? "Subtitle checked and queued to be installed."
              : null
          }
        />
      </Form>
      {target !== undefined && (
        <ReplaceSidecars target={target} actorId={user.id} />
      )}
    </>
  );
}

export function SubtitlesPage() {
  const [search, setSearch] = useState("");
  const headingId = useId();
  const targets = useQuery({
    queryKey: ["subtitle-targets", search],
    queryFn: async () =>
      readApi(
        `/admin/subtitles/targets?q=${encodeURIComponent(search)}`,
        SubtitleTargetListSchema,
      ),
  });
  function find(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new FormData(event.currentTarget).get("query");
    if (typeof query !== "string") throw new TypeError("Missing query");
    setSearch(query);
  }
  return (
    <>
      <PageTitle title="Subtitles">
        <p>Add a subtitle file to a video, or replace one that is installed.</p>
      </PageTitle>
      <Panel
        title="Add a subtitle file"
        description="Media checks the file before installing it. Choose an installed sidecar below to queue a replacement."
      >
        <search>
          <form onSubmit={find}>
            <FieldRow>
              <TextField
                label="Find a video"
                description="Search your library by title."
                name="query"
                type="search"
                maxLength={200}
                autoComplete="off"
              />
              <Button type="submit">
                <SearchIcon aria-hidden="true" />
                Search
              </Button>
            </FieldRow>
          </form>
        </search>
        <h3 className="sr-only" id={headingId}>
          Subtitle details
        </h3>
        {targets.isPending && (
          <SkeletonRows label="Loading videos" rows={4} tall />
        )}
        {targets.error !== null && (
          <LoadError
            what="Videos"
            error={targets.error}
            retry={() => {
              void targets.refetch();
            }}
          />
        )}
        {targets.data?.length === 0 && (
          <EmptyNote>
            {search === ""
              ? "Your library has no videos a subtitle can be added to yet."
              : `No video matches “${search}”. Try part of the title.`}
          </EmptyNote>
        )}
        {targets.data !== undefined && targets.data.length > 0 && (
          <UploadForm targets={targets.data} headingId={headingId} />
        )}
      </Panel>
    </>
  );
}
