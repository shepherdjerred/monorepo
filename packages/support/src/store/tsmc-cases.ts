import { createHash } from "node:crypto";
import type { TsmcSnapshot } from "./tsmc-snapshot.ts";

type TsmcTicket = TsmcSnapshot["tickets"][number];
type ImportedComment = TsmcSnapshot["comments"][number] & { sequence: number };

/** Same ticket source identity as SupportTicketLinks.LegacyTicket in Java. */
export function tsmcLegacySubmissionId(
  ticket: Pick<TsmcTicket, "server" | "id" | "created_ms">,
) {
  const name = `tsmc:legacy:${ticket.server}:${String(ticket.id)}:${String(ticket.created_ms)}`;
  return nameUuidV3(name);
}

function nameUuidV3(name: string): string {
  const bytes = createHash("md5").update(name, "utf8").digest();
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x30, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  return [
    bytes.toString("hex", 0, 4),
    bytes.toString("hex", 4, 6),
    bytes.toString("hex", 6, 8),
    bytes.toString("hex", 8, 10),
    bytes.toString("hex", 10),
  ].join("-");
}

const systemReporter = nameUuidV3("thestorm:agent");
export function isTsmcSystemReporter(reporter: string): boolean {
  return reporter === systemReporter;
}
// The Storm uses this redaction for system-authored comments in player views.
const playerIdPattern =
  /\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\b/giu;
export function tsmcDisplayText(author: string, body: string): string {
  return author === systemReporter
    ? body.replaceAll(playerIdPattern, "Unknown player")
    : body;
}
export const tsmcCaseStates = {
  open: "needs-reply",
  claimed: "investigating",
  escalated: "needs-reply",
  resolved: "resolved",
} as const;
export const tsmcCasePriorities = {
  low: "low",
  normal: "normal",
  urgent: "high",
} as const;

function sourceLocation({ world, x, y, z }: TsmcTicket): string | undefined {
  if (world === null || x === null || y === null || z === null) return;
  return `${world} ${String(x)} ${String(y)} ${String(z)}`.trim().slice(0, 240);
}

function messages(
  ticket: TsmcTicket,
  comments: readonly ImportedComment[],
  system: boolean,
) {
  return [
    {
      sequence: 1,
      kind: system ? "note" : "inbound",
      author: system ? "The Storm" : "Reporter",
      body: ticket.summary,
      createdAt: new Date(ticket.created_ms),
    },
    ...comments.map((comment) => {
      const isNote = system || comment.staff_only === 1;
      const fromReporter = comment.author === ticket.reporter;
      const fromAgent = comment.author === systemReporter;
      return {
        sequence: comment.sequence,
        kind: isNote ? "note" : fromReporter ? "inbound" : "reply",
        author: fromAgent
          ? "The Storm"
          : isNote
            ? comment.author
            : fromReporter
              ? "Reporter"
              : "Staff",
        body: tsmcDisplayText(comment.author, comment.body),
        createdAt: new Date(comment.at_ms),
      };
    }),
  ];
}

export function prepareTsmcCases(snapshot: TsmcSnapshot) {
  const commentsByTicket = Map.groupBy(
    snapshot.comments,
    (row) => row.ticket_id,
  );
  const triagesByTicket = Map.groupBy(snapshot.triages, (row) => row.ticket_id);
  const duplicatesByTicket = Map.groupBy(
    snapshot.duplicates,
    (row) => row.ticket_id,
  );
  const decisionsByTicket = Map.groupBy(
    snapshot.decisions,
    (row) => row.ticket_id,
  );
  return snapshot.tickets.map((ticket) => {
    const comments = (
      commentsByTicket
        .get(ticket.id)
        ?.toSorted((left, right) => left.id - right.id) ?? []
    ).map((comment, index) => ({ ...comment, sequence: index + 2 }));
    const system = isTsmcSystemReporter(ticket.reporter);
    const thread = messages(ticket, comments, system);
    const submissionId = tsmcLegacySubmissionId(ticket);
    const location = sourceLocation(ticket);
    return {
      case: {
        product: "tsmc",
        environment: snapshot.environment,
        channel: "minecraft",
        requesterId: system ? null : `${ticket.server}:${ticket.reporter}`,
        requester: system ? "The Storm" : ticket.reporter,
        conversationId: `tsmc:${ticket.server}:ticket:${submissionId}`,
        title: `Minecraft ticket · ${ticket.category}`,
        context: {
          server: ticket.server,
          category: ticket.category,
          ticketNumber: String(ticket.id),
          ...(location === undefined ? {} : { location }),
        },
        kind: ticket.category === "feedback" ? "idea" : "question",
        state: tsmcCaseStates[ticket.status],
        priority: tsmcCasePriorities[ticket.priority],
        owner: ticket.claimer,
        revision: thread.length,
        lastInboundRevision:
          thread.findLastIndex(({ kind }) => kind === "inbound") + 1,
        createdAt: new Date(ticket.created_ms),
        updatedAt: new Date(ticket.updated_ms),
        messages: { create: thread },
      },
      history: {
        server: ticket.server,
        legacyNumber: BigInt(ticket.id),
        legacyCreatedAt: new Date(ticket.created_ms),
        privateEvidence: {
          version: 1,
          submissionId,
          ticket,
          comments,
          triages: triagesByTicket.get(ticket.id) ?? [],
          duplicateLinks: duplicatesByTicket.get(ticket.id) ?? [],
          agentDecisions: decisionsByTicket.get(ticket.id) ?? [],
        },
      },
    };
  });
}
