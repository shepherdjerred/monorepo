import { Banner, Button } from "@shepherdjerred/console-ui";

export type Notice = {
  readonly severity: "ok" | "error";
  readonly text: string;
};

export type NoticeBannerProps = {
  readonly notice: Notice | null;
  readonly onDismiss: () => void;
};

export function NoticeBanner({
  notice,
  onDismiss,
}: NoticeBannerProps): React.JSX.Element | null {
  if (notice === null) {
    return null;
  }

  return (
    <Banner
      severity={notice.severity}
      role={notice.severity === "error" ? "alert" : "status"}
      actions={<Button onClick={onDismiss}>Dismiss</Button>}
    >
      {notice.text}
    </Banner>
  );
}
