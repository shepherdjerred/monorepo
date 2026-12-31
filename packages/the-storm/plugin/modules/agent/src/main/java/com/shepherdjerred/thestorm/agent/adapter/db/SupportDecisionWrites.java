package com.shepherdjerred.thestorm.agent.adapter.db;

import static com.shepherdjerred.thestorm.agent.adapter.db.generated.Tables.AGENT_SUPPORT_DECISION_WRITE;

import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/** Permits the live Agent journal to record and review decisions for the authoritative server. */
record SupportDecisionWrites(String environment, String server) {
  SupportDecisionWrites {
    if (!environment.equals("beta") && !environment.equals("prod")) {
      throw new IllegalArgumentException("Expected beta or prod Support decision authority");
    }
  }

  void record(DSLContext dsl, int ticket) {
    var confirmed =
        DSL.condition(
            """
            EXISTS (
              SELECT 1 FROM ticket_support_link AS link
              WHERE link.server = ? AND link.legacy_id = ?
              AND (
                EXISTS (
                  SELECT 1 FROM ticket
                  WHERE server = link.server AND id = link.legacy_id
                  AND created_ms = link.legacy_created_ms
                )
                OR EXISTS (
                  SELECT 1 FROM ticket_support_submission AS reservation
                  WHERE reservation.server = link.server AND reservation.legacy_id = link.legacy_id
                  AND reservation.legacy_created_ms = link.legacy_created_ms
                )
              )
            )
            """,
            server,
            ticket);
    if (!dsl.fetchExists(DSL.selectOne().where(confirmed))) {
      throw new IllegalStateException("A Support case receipt is required to log this decision");
    }
    permit(dsl, "record", ticket);
  }

  void review(DSLContext dsl, int decision) {
    permit(dsl, "review", decision);
  }

  private void permit(DSLContext dsl, String operation, int number) {
    var authority =
        DSL.condition(
            """
            EXISTS (
              SELECT 1 FROM ticket_support_authority AS authority
              JOIN ticket_export_fence AS fence USING (server, run_id)
              WHERE authority.server = ? AND authority.environment = ?
            )
            """,
            server,
            environment);
    if (!dsl.fetchExists(DSL.selectOne().where(authority))) {
      throw new IllegalStateException(
          "Support is not authoritative for this agent environment and server");
    }
    dsl.insertInto(AGENT_SUPPORT_DECISION_WRITE)
        .set(AGENT_SUPPORT_DECISION_WRITE.SERVER, server)
        .set(AGENT_SUPPORT_DECISION_WRITE.OPERATION, operation)
        .set(AGENT_SUPPORT_DECISION_WRITE.NUMBER, number)
        .execute();
  }

  void finish(DSLContext dsl) {
    dsl.deleteFrom(AGENT_SUPPORT_DECISION_WRITE)
        .where(AGENT_SUPPORT_DECISION_WRITE.SERVER.eq(server))
        .execute();
  }
}
