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

const SlotRowSchema = z.object({
  slotId: z.string(),
  slotDate: z.string().nullable(),
  rowIds: z.array(z.string()),
});
export type CalendarSlotRow = z.infer<typeof SlotRowSchema>;

const CountRowSchema = z.object({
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

/**
 * Execute SQL-level visibility, monitoring, ownership, re-release, historical
 * TBA, and binge-slot grouping BEFORE pagination, returning exact counts and
 * the paginated slot row IDs.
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

  const ctes = buildCalendarCtesSql(context);
  const activeTable =
    context.query.view === "tba"
      ? Prisma.sql`tba_slots`
      : Prisma.sql`dated_slots`;

  const counts = z.array(CountRowSchema).parse(
    await tx.$queryRaw(Prisma.sql`
      ${ctes}
      SELECT
        (SELECT COUNT(*)::int FROM ${activeTable}) AS "totalCount",
        (SELECT COUNT(*)::int FROM tba_slots) AS "tbaCount"
    `),
  )[0] ?? { totalCount: 0, tbaCount: 0 };

  const offset =
    context.cursor === null && context.query.offset !== undefined
      ? context.query.offset
      : 0;
  const rows = z.array(SlotRowSchema).parse(
    await tx.$queryRaw(Prisma.sql`
      ${ctes}
      SELECT s."slotId", s."slotDate", s."rowIds"
      FROM ${activeTable} s
      WHERE ${cursorWhereSql(context.query.view, context.cursor)}
      ORDER BY s."slotDate" ASC NULLS LAST, s."slotId" ASC
      LIMIT ${context.query.limit + 1}
      OFFSET ${offset}
    `),
  );

  return {
    slots: rows.slice(0, context.query.limit),
    totalCount: counts.totalCount,
    hasMore: rows.length > context.query.limit,
    tbaCount: counts.tbaCount,
  };
}
