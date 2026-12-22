import { useMutation } from "@tanstack/react-query";
import type { ProviderStatus } from "#shared/admin.ts";
import { ProviderTestResponseSchema } from "#shared/interactive-search/contract.ts";
import { queryClient, writeApi } from "#client/api.ts";
import { useUser } from "#client/shell/user.ts";
import { Button } from "#client/ui/button.tsx";
import { Badge } from "#client/ui/feedback.tsx";
import { classNames } from "#client/ui/class-names.ts";
import styles from "./providers.module.css";

const cx = classNames(styles);

export function ProviderConnectionTest({
  provider,
}: {
  provider: ProviderStatus;
}) {
  const user = useUser();
  const test = useMutation({
    mutationFn: () =>
      writeApi({
        actorId: user.id,
        path: `/manage/providers/${encodeURIComponent(provider.id)}/test`,
        body: {},
        schema: ProviderTestResponseSchema,
        sensitive: true,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin-providers"] });
    },
  });
  return (
    <div className={cx("testRow")}>
      <Button
        variant="quiet"
        disabled={test.isPending}
        onClick={() => {
          test.mutate();
        }}
      >
        {test.isPending ? "Testing connection…" : "Test connection"}
      </Button>
      {test.data !== undefined && (
        <div className={cx("testResult")} role="status">
          <Badge tone={test.data.ok ? "ok" : "danger"}>
            {test.data.ok ? "Pass" : "Fail"} · {String(test.data.latencyMs)} ms
          </Badge>
          <span className={cx("note")}>{test.data.message}</span>
        </div>
      )}
      {test.error !== null && (
        <div className={cx("testResult")} role="alert">
          <Badge tone="danger">Fail</Badge>
          <span className={cx("note")}>{test.error.message}</span>
        </div>
      )}
    </div>
  );
}
