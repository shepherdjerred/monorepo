package com.shepherdjerred.thestorm.tickets.adapter.db;

import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_EXPORT_FENCE;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;
import java.util.UUID;
import org.jooq.DSLContext;

/** Controls the durable write fence for a single server's Support history export. */
public final class SupportTicketFence {
  private SupportTicketFence() {}

  public static void main(String[] args) throws IOException {
    System.out.println(run(args));
  }

  static String run(String[] args) throws IOException {
    if (args.length < 3 || args.length > 4) {
      throw new IllegalArgumentException(
          "Expected status|freeze|thaw, server, SQLite file, and run ID for writes");
    }
    var command = args[0];
    var server = new TicketConfig(1, args[1]).serverId();
    var file = Path.of(args[2]).toRealPath();
    if (!Files.isRegularFile(file)) {
      throw new IllegalArgumentException("Expected an existing SQLite file");
    }
    if (command.equals("status") && args.length == 3) {
      return StormDatabase.inspect(
          file,
          dsl ->
              activeRun(dsl, server)
                  .map(id -> "frozen " + server + " " + id)
                  .orElseGet(() -> "open " + server));
    }
    if (args.length != 4 || (!command.equals("freeze") && !command.equals("thaw"))) {
      throw new IllegalArgumentException("Expected freeze or thaw with the exact run ID");
    }
    var runId = UUID.fromString(args[3]);
    try (var database = StormDatabase.open(file)) {
      return database.write(dsl -> change(dsl, command, server, runId)).join();
    }
  }

  private static String change(DSLContext dsl, String command, String server, UUID runId) {
    var current = activeRun(dsl, server);
    if (current.isPresent() && !current.orElseThrow().equals(runId)) {
      throw new IllegalStateException("Ticket export belongs to another run");
    }
    if (command.equals("thaw")) {
      dsl.deleteFrom(TICKET_EXPORT_FENCE).where(TICKET_EXPORT_FENCE.SERVER.eq(server)).execute();
      return "open " + server;
    }
    dsl.insertInto(TICKET_EXPORT_FENCE)
        .set(TICKET_EXPORT_FENCE.SERVER, server)
        .set(TICKET_EXPORT_FENCE.RUN_ID, runId.toString())
        .onConflict(TICKET_EXPORT_FENCE.SERVER)
        .doNothing()
        .execute();
    return "frozen " + server + " " + runId;
  }

  private static Optional<UUID> activeRun(DSLContext dsl, String server) {
    return dsl.select(TICKET_EXPORT_FENCE.RUN_ID)
        .from(TICKET_EXPORT_FENCE)
        .where(TICKET_EXPORT_FENCE.SERVER.eq(server))
        .fetchOptional(TICKET_EXPORT_FENCE.RUN_ID)
        .map(UUID::fromString);
  }
}
