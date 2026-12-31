import type { ApprovalRequest } from "@shepherdjerred/iris-protocol/approvals";
import {
  ApprovalKvList,
  collectKvRows,
  ExpandablePreview,
  extractFlagValue,
  readString,
  readStringList,
  type DetailRecord,
  type KvRow,
} from "#src/features/approvals/approval-field-utils.tsx";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";

const HA_SKIP_KEYS = new Set([
  "subcommand",
  "domain",
  "service",
  "target",
  "entityId",
  "entity_id",
  "args",
  "commandText",
  "allowTimedGrant",
  "risk",
]);
const FALLBACK_SKIP_KEYS = new Set([
  "allowTimedGrant",
  "risk",
  "truncated",
  "diffTruncated",
  "diffLines",
]);

function formatMcTargetLabel(details: DetailRecord, scopeKey: string): string {
  const target = readString(details, "target").toLowerCase();
  if (target === "live" || scopeKey.startsWith("mc:live")) return "Live TSMC";
  if (target === "sandbox") return "TSMC Sandbox";
  return target === "" ? "Live TSMC" : `TSMC · ${target}`;
}

function resolveMcCommandText(
  details: DetailRecord,
  args: readonly string[],
): string {
  const direct =
    readString(details, "commandText") || readString(details, "command");
  if (direct !== "") return direct;
  const cmdList = readStringList(details, "command");
  if (cmdList.length > 0) return cmdList.join(" ");
  return args.length > 0 ? `toolkit mc ${args.join(" ")}` : "";
}

export function McCommandCard({ item }: { readonly item: ApprovalRequest }) {
  const { details, scopeKey } = item;
  const args = readStringList(details, "args");
  const serverLabel = formatMcTargetLabel(details, scopeKey);
  const firstPositional = args.find((token) => !token.startsWith("-")) ?? "";
  const subcommand = readString(details, "subcommand") || firstPositional;
  const commandText = resolveMcCommandText(details, args);
  const reason =
    readString(details, "reason") || extractFlagValue(args, ["--reason"]);

  return (
    <div className="iris-approval-card-body">
      {commandText === "" ? null : (
        <div className="iris-approval-terminal">
          <div className="iris-approval-box-head">
            <span className="iris-approval-mono">{serverLabel}</span>
            {subcommand === "" ? null : (
              <span className="iris-approval-tag">{subcommand}</span>
            )}
          </div>
          <pre className="iris-approval-cmd">{commandText}</pre>
        </div>
      )}
      {reason === "" ? null : <p className="iris-approval-hint">{reason}</p>}
    </div>
  );
}

function resolveDiscordActionLabel(details: DetailRecord, scopeKey: string) {
  const raw = (
    readString(details, "action") ||
    readString(details, "subcommand") ||
    (scopeKey.split(":")[1] ?? "")
  ).toLowerCase();
  if (raw === "slash" || raw === "command") {
    return { label: "Slash command", isSlash: true };
  }
  if (raw === "voice_join") return { label: "Join voice", isSlash: false };
  if (raw === "voice_leave") return { label: "Leave voice", isSlash: false };
  if (raw === "voice" || raw.startsWith("voice_")) {
    return { label: "Voice", isSlash: false };
  }
  if (raw.startsWith("daemon")) {
    return { label: "Discord daemon", isSlash: false };
  }
  return { label: "Send message", isSlash: false };
}

function resolveDiscordIdentity(
  details: DetailRecord,
  args: readonly string[],
): string {
  const explicit = (
    readString(details, "identity") ||
    readString(details, "as") ||
    readString(details, "actor") ||
    extractFlagValue(args, ["--as"])
  ).toLowerCase();
  if (explicit === "user" || details["asUser"] === true) return "as user";
  if (explicit === "bot" || details["asBot"] === true) return "as bot";
  return explicit === "" || explicit === "default" ? "" : `as ${explicit}`;
}

function resolveDiscordChannel(
  details: DetailRecord,
  scopeKey: string,
  args: readonly string[],
): string {
  const name = readString(details, "channelName");
  const id =
    readString(details, "channelId") ||
    readString(details, "channel") ||
    extractFlagValue(args, ["--channel", "-c"]) ||
    (scopeKey.split(":")[2] ?? "");
  if (name !== "" && id !== "") return `#${name.replace(/^#+/u, "")} (${id})`;
  if (name !== "") return `#${name.replace(/^#+/u, "")}`;
  return id === "" ? "" : `#${id.replace(/^#+/u, "")}`;
}

function resolveDiscordSlashBlock(
  details: DetailRecord,
  args: readonly string[],
  isSlash: boolean,
): string {
  const direct =
    readString(details, "commandText") || readString(details, "slashCommand");
  if (direct !== "") return direct;
  const cmd = readString(details, "command");
  if (cmd !== "") {
    const cmdArgs = readStringList(details, "commandArgs");
    const head = isSlash ? `/${cmd.replace(/^\/+/u, "")}` : cmd;
    return cmdArgs.length > 0 ? `${head} ${cmdArgs.join(" ")}` : head;
  }
  return isSlash && args.length > 0 ? `toolkit discord ${args.join(" ")}` : "";
}

export function DiscordWriteCard({
  item,
  compact,
}: {
  readonly item: ApprovalRequest;
  readonly compact: boolean;
}) {
  const { details, scopeKey } = item;
  const args = readStringList(details, "args");
  const { label: actionLabel, isSlash } = resolveDiscordActionLabel(
    details,
    scopeKey,
  );
  const channel = resolveDiscordChannel(details, scopeKey, args);
  const identity = resolveDiscordIdentity(details, args);
  const messagePreview =
    readString(details, "messagePreview") ||
    readString(details, "message") ||
    readString(details, "content");
  const slashCommand = resolveDiscordSlashBlock(details, args, isSlash);

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-msg-card">
        <div className="iris-approval-box-head">
          <span className="iris-approval-meta-row">
            {channel === "" ? (
              <span className="iris-approval-title">{actionLabel}</span>
            ) : (
              <>
                <code className="iris-approval-mono">{channel}</code>
                <span className="iris-approval-scope" aria-hidden="true">
                  ·
                </span>
                <span className="iris-approval-scope">{actionLabel}</span>
              </>
            )}
            {identity === "" ? null : (
              <span className="iris-approval-tag">{identity}</span>
            )}
          </span>
          {details["allowTimedGrant"] === true ? null : (
            <span className="iris-approval-tag">Once only</span>
          )}
        </div>
        {messagePreview === "" ? null : (
          <ExpandablePreview
            text={messagePreview}
            truncated={details["truncated"] === true}
            compact={compact}
            variant="bubble"
          />
        )}
        {slashCommand === "" ? null : (
          <pre className="iris-approval-cmd">{slashCommand}</pre>
        )}
      </div>
    </div>
  );
}

export function IMessageCard({
  item,
  compact,
}: {
  readonly item: ApprovalRequest;
  readonly compact: boolean;
}) {
  const { details, scopeKey } = item;
  const recipient =
    readString(details, "to") ||
    (scopeKey.startsWith("imessage:") ? scopeKey.slice(9) : scopeKey);
  const dryRun = details["dryRun"] === true;
  const body =
    readString(details, "bodyPreview") || readString(details, "body");

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-msg-card">
        <div className="iris-approval-box-head">
          <span className="iris-approval-meta-row">
            <span className="iris-approval-scope">To</span>
            <span className="iris-approval-title">
              {recipient || "Recipient"}
            </span>
          </span>
          <span className="iris-approval-tag">
            {dryRun ? "Dry-run" : "iMessage"}
          </span>
        </div>
        <ExpandablePreview
          text={body}
          truncated={details["truncated"] === true}
          compact={compact}
          variant="bubble"
        />
      </div>
    </div>
  );
}

function resolveHaActionBadge(details: DetailRecord): string {
  const domain = readString(details, "domain");
  const service = readString(details, "service");
  if (
    domain !== "" &&
    service !== "" &&
    domain !== "unknown" &&
    service !== "unknown"
  ) {
    return `${domain}.${service}`;
  }
  const target = readString(details, "target");
  if (target !== "") return target;
  const subcommand = readString(details, "subcommand");
  const action = readString(details, "action");
  if (subcommand === "automations" && action !== "") {
    return `automation.${action}`;
  }
  const eventType = readString(details, "eventType");
  if (subcommand === "fire" && eventType !== "") return `event.${eventType}`;
  return subcommand || "Home Assistant";
}

export function HaCallCard({ item }: { readonly item: ApprovalRequest }) {
  const { details } = item;
  const args = readStringList(details, "args");
  const badge = resolveHaActionBadge(details);
  const entityId =
    readString(details, "entityId") ||
    readString(details, "entity_id") ||
    extractFlagValue(args, ["--entity", "--entity-id", "-e"]);
  const commandText =
    readString(details, "commandText") ||
    (args.length > 0 ? `toolkit ha ${args.join(" ")}` : "");

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-meta-row">
        <span className="iris-approval-code-chip">{badge}</span>
        {entityId === "" ? null : (
          <>
            <span className="iris-approval-scope" aria-hidden="true">
              →
            </span>
            <code className="iris-approval-mono">{entityId}</code>
          </>
        )}
      </div>
      {commandText === "" ? null : (
        <pre className="iris-approval-cmd is-subtle">{commandText}</pre>
      )}
      <ApprovalKvList rows={collectKvRows(details, HA_SKIP_KEYS)} />
    </div>
  );
}

export function CredentialExecCard({
  item,
}: {
  readonly item: ApprovalRequest;
}) {
  const { details } = item;
  const itemRef = readString(details, "itemRef");
  const envVar = readString(details, "envVar");
  const cwd = readString(details, "cwd");
  const commandLine =
    readString(details, "commandLine") ||
    readStringList(details, "command").join(" ");

  return (
    <div className="iris-approval-card-body">
      {itemRef === "" && envVar === "" ? null : (
        <div className="iris-approval-meta-row">
          {itemRef === "" ? null : (
            <span className="iris-approval-code-chip">{itemRef}</span>
          )}
          {itemRef !== "" && envVar !== "" ? (
            <span className="iris-approval-scope" aria-hidden="true">
              →
            </span>
          ) : null}
          {envVar === "" ? null : (
            <code className="iris-approval-mono">{envVar}</code>
          )}
        </div>
      )}
      {commandLine === "" ? null : (
        <pre className="iris-approval-cmd">{commandLine}</pre>
      )}
      <ApprovalKvList
        rows={cwd === "" ? [] : [{ label: "Directory", value: cwd }]}
      />
    </div>
  );
}

function readPasskeyOrigin(url: string | undefined): string {
  const safe = safeHttpsUrl(url);
  if (safe === null) return "";
  try {
    return new URL(safe).host;
  } catch {
    return "";
  }
}

export function VaultRequestCard({ item }: { readonly item: ApprovalRequest }) {
  const { details, externalApprovalUrl } = item;
  const domain = readString(details, "domain");
  const topUrl = readString(details, "topUrl");
  const origin = readPasskeyOrigin(externalApprovalUrl);
  const pairs: readonly (readonly [string, string])[] = [
    ["Domain", domain],
    ["Item", readString(details, "title")],
    ["Hint", readString(details, "hint")],
    ["Reason", readString(details, "reason")],
    ["Page", topUrl === domain ? "" : topUrl],
  ];
  const rows: KvRow[] = [];
  for (const [label, value] of pairs) {
    if (value !== "") rows.push({ label, value });
  }

  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-meta-row">
        <span className="iris-approval-tag">
          {origin === "" ? "Passkey protected" : `Passkey · ${origin}`}
        </span>
        {details["includeIdentity"] === true ? (
          <span className="iris-approval-tag">Includes identity</span>
        ) : null}
      </div>
      <ApprovalKvList rows={rows} />
    </div>
  );
}

export function GenericDetailsCard({
  details,
}: {
  readonly details: DetailRecord;
}) {
  const rows = collectKvRows(details, FALLBACK_SKIP_KEYS);
  return rows.length === 0 ? null : (
    <div className="iris-approval-card-body">
      <ApprovalKvList rows={rows} />
    </div>
  );
}
