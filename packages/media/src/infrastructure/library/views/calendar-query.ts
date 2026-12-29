import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import type { CalendarQuery } from "#shared/household/calendar.ts";
import {
  buildCalendarCtesSql,
  type CalendarSqlContext,
} from "./calendar-sql.ts";

export type CalendarQueryContext = CalendarSqlContext & {
  cursor: { date: string | null; id: string } | null;
};

export type CalendarSlotRow = {
  slotId: string;
  slotDate: string | null;
  rowIds: string[];
};

const CombinedSlotRowSchema = z.object({
  slotId: z.string().nullable(),
  slotDate: z.string().nullable(),
  rowIds: z.array(z.string()).nullable(),
  totalCount: z.int().nonnegative(),
  tbaCount: z.int().nonnegative(),
});

export type CalendarSlotPage = {
  slots: CalendarSlotRow[];
  totalCount: number;
  hasMore: boolean;
  tbaCount: number;
};

function cursorWhereSql(
  view: CalendarQuery["view"],
  cursor: { date: string | null; id: string } | null,
): Prisma.Sql {
  if (cursor === null) return Prisma.sql`TRUE`;
  if (view === "tba" || cursor.date === null) {
    return Prisma.sql`s."slotId" > ${cursor.id}`;
  }
  return Prisma.sql`
    (s."slotDate" > ${cursor.date} OR (s."slotDate" = ${cursor.date} AND s."slotId" > ${cursor.id}))
  `;
}

function calendarSlotsSql(
  context: CalendarQueryContext,
  offset: number,
): Prisma.Sql {
  const ctes = buildCalendarCtesSql(context);
  const activeTable =
    context.query.view === "tba"
      ? Prisma.sql`tba_slots`
      : Prisma.sql`dated_slots`;
  return Prisma.sql`
    ${ctes},
    counted_slots AS (
      SELECT
        s."slotId",
        s."slotDate",
        s."rowIds",
        COUNT(*) OVER ()::int AS "totalCount"
      FROM ${activeTable} s
    ),
    paged_slots AS (
      SELECT s."slotId", s."slotDate", s."rowIds", s."totalCount"
      FROM counted_slots s
      WHERE ${cursorWhereSql(context.query.view, context.cursor)}
      ORDER BY s."slotDate" ASC NULLS LAST, s."slotId" ASC
      LIMIT ${context.query.limit + 1}
      OFFSET ${offset}
    ),
    summary AS (
      SELECT
        COALESCE((SELECT MAX("totalCount") FROM counted_slots), 0)::int AS "totalCount",
        (SELECT COUNT(*)::int FROM tba_slots) AS "tbaCount"
    )
    SELECT
      p."slotId",
      p."slotDate",
      p."rowIds",
      COALESCE(p."totalCount", summary."totalCount")::int AS "totalCount",
      summary."tbaCount"
    FROM summary
    LEFT JOIN paged_slots p ON TRUE
    ORDER BY p."slotDate" ASC NULLS LAST, p."slotId" ASC
  `;
}

/**
 * Execute SQL-level visibility, monitoring, ownership, re-release, historical
 * TBA, and binge-slot grouping BEFORE pagination in a single CTE evaluation,
 * returning exact counts via `COUNT(*) OVER()` and the paginated slot row IDs.
 */
export async function queryCalendarSlots(
  tx: Prisma.TransactionClient,
  context: CalendarQueryContext,
): Promise<CalendarSlotPage> {
  if (
    context.permittedMediaKinds.length === 0 ||
    context.permittedSectionIds.length === 0
  ) {
    return { slots: [], totalCount: 0, hasMore: false, tbaCount: 0 };
  }
  const offset =
    context.cursor === null && context.query.offset !== undefined
      ? context.query.offset
      : 0;
  const rawRows = z
    .array(CombinedSlotRowSchema)
    .parse(await tx.$queryRaw(calendarSlotsSql(context, offset)));

  const first = rawRows[0];
  const rows: CalendarSlotRow[] = rawRows.flatMap((row) =>
    row.slotId === null || row.rowIds === null
      ? []
      : [{ slotId: row.slotId, slotDate: row.slotDate, rowIds: row.rowIds }],
  );

  return {
    slots: rows.slice(0, context.query.limit),
    totalCount: first?.totalCount ?? 0,
    hasMore: rows.length > context.query.limit,
    tbaCount: first?.tbaCount ?? 0,
  };
}
