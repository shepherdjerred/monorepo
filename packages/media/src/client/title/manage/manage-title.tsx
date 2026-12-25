import type { MediaDetail } from "#shared/api.ts";
import type { MediaUser } from "#shared/contract.ts";
import type { DefaultTargetView } from "#shared/editions/target-view.ts";
import { MediaProgress } from "#client/media-progress/panel.tsx";
import { ReleaseCandidates } from "#client/releases/candidates.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { ChangePanel } from "./change.tsx";
import { RecordedFiles } from "./files.tsx";
import { History } from "./history.tsx";
import { Standing } from "./standing.tsx";
import styles from "./manage.module.css";

const cx = classNames(styles);

/**
 * The Manage view of a title page: the owner's tools for one title, in the
 * order the owner asks about it. Where it stands, what is happening now, what
 * can be changed, what files it has, which releases were considered, and what
 * happened before. A member never downloads this module: the title page
 * imports it only when the owner opens the view.
 *
 * `paired` is false while the title's details and its command versions
 * disagree; controls that would send a command are inert until the page has
 * read both again.
 */
export function ManageTitle({
  user,
  media,
  context,
  paired,
}: {
  user: MediaUser;
  media: MediaDetail;
  context: DefaultTargetView;
  paired: boolean;
}) {
  return (
    <div className={cx("page")}>
      <Standing user={user} media={media} id="standing" />
      <MediaProgress
        id="now"
        visibility={media.visibility}
        importProgress={media.importProgress}
        arrivingFrom={media.arrivingFrom}
        heading="What is happening now"
        description="Whether the title can be watched, and the downloads and seeding behind it."
      />
      <div inert={!paired}>
        <ChangePanel user={user} media={media} context={context} id="change" />
      </div>
      <RecordedFiles media={media} id="files" />
      <div inert={!paired}>
        <ReleaseCandidates
          key={media.id}
          user={user}
          mediaId={media.id}
          context={context}
          id="releases"
        />
      </div>
      <History media={media} id="history" />
    </div>
  );
}
