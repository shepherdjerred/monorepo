package com.shepherdjerred.thestorm.agent.adapter.db;

import static com.shepherdjerred.thestorm.agent.adapter.db.generated.Tables.AGENT_DECISION;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/** Decisions and review actions associated with one player. */
public final class JooqPlayerReset {

  private final StormDatabase database;

  public JooqPlayerReset(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl -> dsl.deleteFrom(AGENT_DECISION).where(associated(player)).execute())
        .thenAccept(ignored -> {});
  }

  /** Part of the same transaction that erases the retained tickets referenced by decisions. */
  public static void eraseRetained(DSLContext dsl, String server, UUID player) {
    var ticket = DSL.table(DSL.name("ticket"));
    var ticketNumber = DSL.field(DSL.name("ticket", "id"), Integer.class);
    var ticketServer = DSL.field(DSL.name("ticket", "server"), String.class);
    var reporter = DSL.field(DSL.name("ticket", "reporter"), String.class);
    dsl.deleteFrom(AGENT_DECISION)
        .where(AGENT_DECISION.SERVER.eq(server))
        .and(
            associated(player)
                .or(
                    AGENT_DECISION.TICKET_ID.in(
                        dsl.select(ticketNumber)
                            .from(ticket)
                            .where(ticketServer.eq(server))
                            .and(reporter.eq(player.toString())))))
        .execute();
  }

  private static Condition associated(UUID player) {
    var id = player.toString();
    return AGENT_DECISION
        .PLAYER
        .eq(id)
        .or(AGENT_DECISION.OVERTURNED_BY.eq(id))
        .or(AGENT_DECISION.ENDORSED_BY.eq(id));
  }
}
