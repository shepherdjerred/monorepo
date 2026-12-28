import { CAPACITY_ROOTS } from "#shared/capacity/contract.ts";
import type { CapacityRoleView, CapacityView } from "#shared/capacity/view.ts";
import { dateLabel } from "#client/components.tsx";
import {
  capacityReasons,
  capacityStates,
} from "#client/capacity/presentation.ts";
import type { StatusTone } from "#client/status/tone.ts";
import { classNames } from "#client/ui/class-names.ts";
import { Badge, Callout } from "#client/ui/feedback.tsx";
import { Panel } from "#client/ui/panel.tsx";
import styles from "./system.module.css";

const cx = classNames(styles);

const VOLUME_META: Record<
  CapacityRoleView["role"],
  { title: string; path: string }
> = {
  movies: { title: "Movies", path: CAPACITY_ROOTS.movies },
  tv: { title: "TV", path: CAPACITY_ROOTS.tv },
  downloads: { title: "Downloads", path: CAPACITY_ROOTS.downloads },
};

const STATE_TONES: Record<CapacityRoleView["state"], StatusTone> = {
  current: "ok",
  missing: "warn",
  unavailable: "warn",
  future: "warn",
  stale: "warn",
};

const TIB = 1024 ** 4;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** Human-readable binary byte size (TiB / GiB / MiB) for storage gauges. */
export function formatStorageBytes(bytes: bigint): string {
  const num = Number(bytes);
  if (num >= TIB) return `${(num / TIB).toFixed(2)} TiB`;
  if (num >= GIB) return `${(num / GIB).toFixed(1)} GiB`;
  return `${(num / MIB).toFixed(0)} MiB`;
}

function VolumeRow({ role }: { role: CapacityRoleView }) {
  const meta = VOLUME_META[role.role];
  const hasCurrent =
    role.state === "current" &&
    role.totalBytes !== null &&
    role.availableBytes !== null;
  const total = role.totalBytes === null ? 0n : BigInt(role.totalBytes);
  const available =
    role.availableBytes === null ? 0n : BigInt(role.availableBytes);
  const used = total >= available ? total - available : 0n;
  const ratio = total > 0n ? Number((used * 1000n) / total) / 1000 : 0;
  const percent = Math.round(ratio * 100);
  const pressure =
    percent >= 90 ? "danger" : percent >= 80 ? "warn" : undefined;

  return (
    <div className={cx("volume")}>
      <div className={cx("volumeHead")}>
        <p className={cx("volumeTitle")}>
          {meta.title}
          <span className={cx("volumePath")}>{meta.path}</span>
        </p>
        <Badge tone={STATE_TONES[role.state]}>
          {capacityStates[role.state]}
        </Badge>
      </div>
      {hasCurrent ? (
        <>
          <progress
            className={cx("bar")}
            max={1}
            value={ratio}
            data-pressure={pressure}
            aria-label={`${meta.title} (${meta.path}) storage used: ${String(percent)}%`}
          />
          <dl className={cx("stats")}>
            <div>
              <dt>Used / total</dt>
              <dd>
                {formatStorageBytes(used)} / {formatStorageBytes(total)} (
                {String(percent)}%)
              </dd>
            </div>
            <div>
              <dt>Free space</dt>
              <dd>{formatStorageBytes(available)}</dd>
            </div>
            <div>
              <dt>Last observed</dt>
              <dd>
                {role.sampledAt === null ? "Never" : dateLabel(role.sampledAt)}
              </dd>
            </div>
          </dl>
        </>
      ) : (
        <p className={cx("meta")}>
          {role.reason === null
            ? "No sample yet."
            : capacityReasons[role.reason]}
          {role.sampledAt !== null &&
            ` Last sample ${dateLabel(role.sampledAt)}.`}
        </p>
      )}
    </div>
  );
}

/** Displays `/data/movies`, `/data/tv`, and `/downloads` storage capacity observations. */
export function StorageCard({ capacity }: { capacity: CapacityView }) {
  return (
    <Panel
      title="Storage capacity"
      description="Latest observed disk usage for /data/movies, /data/tv, and /downloads. Volumes may share underlying storage."
    >
      {!capacity.samplingEnabled && (
        <Callout tone="neutral">
          Capacity sampling is currently disabled; showing the most recent valid
          measurements.
        </Callout>
      )}
      <div className={cx("volumes")}>
        {capacity.roles.map((role) => (
          <VolumeRow key={role.role} role={role} />
        ))}
      </div>
      <p className={cx("meta")}>Status checked {dateLabel(capacity.asOf)}.</p>
    </Panel>
  );
}
