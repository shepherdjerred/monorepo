package com.shepherdjerred.thestorm.tickets.adapter.db;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.adapter.db.SupportTicketAuthority.ReviewedReceipt;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportImportReceipt;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.Reconciliation;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

/** Offline tool for previewing and applying one server's staged import receipt. */
public final class SupportTicketReconcile {

  private SupportTicketReconcile() {}

  public static void main(String[] args) throws IOException {
    System.out.println(run(args));
  }

  static String run(String[] args) throws IOException {
    if (args.length < 6) {
      throw new IllegalArgumentException(
          "Expected preview|apply|authorize, beta|prod, server, reviewed digest, receipt file, SQLite file");
    }
    var action = args[0];
    if (args.length != (action.equals("authorize") ? 7 : 6)) {
      throw new IllegalArgumentException("Authorize also requires the exact export fence run ID");
    }
    var environment =
        switch (args[1]) {
          case "beta" -> Environment.BETA;
          case "prod" -> Environment.PRODUCTION;
          default -> throw new IllegalArgumentException("Expected beta or prod");
        };
    var config = new TicketConfig(1, args[2]);
    var receipt = Files.readString(Path.of(args[4]));
    var reviewed = SupportImportReceipt.read(receipt, environment, config, args[3]);
    var file = Path.of(args[5]).toRealPath();
    if (!Files.isRegularFile(file)) {
      throw new IllegalArgumentException("Expected an existing SQLite file");
    }
    if (action.equals("authorize")) {
      var run = UUID.fromString(args[6]);
      SupportImportReceipt.requireFenceRun(receipt, run);
      try (var database = StormDatabase.open(file)) {
        var authorization = new ReviewedReceipt(environment, run, args[3], reviewed);
        database.write(dsl -> SupportTicketAuthority.authorize(dsl, authorization)).join();
        return "Support authority recorded for " + environment.id() + "/" + config.serverId();
      }
    }
    var count =
        switch (action) {
          case "preview" -> preview(file, reviewed);
          case "apply" -> apply(file, reviewed);
          default -> throw new IllegalArgumentException("Expected preview or apply");
        };
    return action + " matched " + count + " Support links for " + config.serverId();
  }

  private static int preview(Path file, Reconciliation reviewed) {
    return StormDatabase.inspect(
        file,
        dsl -> {
          JooqSupportTicketLinks.checkReconciliation(dsl, reviewed);
          return reviewed.links().size();
        });
  }

  private static int apply(Path file, Reconciliation reviewed) {
    try (var database = StormDatabase.open(file)) {
      return new JooqSupportTicketLinks(database).reconcile(reviewed).join().size();
    }
  }
}
