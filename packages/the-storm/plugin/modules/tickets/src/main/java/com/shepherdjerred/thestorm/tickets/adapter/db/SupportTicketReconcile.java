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

/** Offline tool for applying one server's receipt and retiring its imported content. */
public final class SupportTicketReconcile {

  private SupportTicketReconcile() {}

  public static void main(String[] args) throws IOException {
    System.out.println(run(args));
  }

  static String run(String[] args) throws IOException {
    if (args.length < 6) {
      throw new IllegalArgumentException(
          "Expected preview|apply|authorize|preview-retire|retire, beta|prod, server, reviewed digest, receipt file, SQLite file");
    }
    var action = args[0];
    var requiresRun = requiresFenceRun(action);
    if (args.length != (requiresRun ? 7 : 6)) {
      throw new IllegalArgumentException(
          "Provide the exact export fence run ID for authority or retirement");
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
    if (requiresRun) {
      var run = UUID.fromString(args[6]);
      SupportImportReceipt.requireFenceRun(receipt, run);
      return runAuthorized(action, file, new ReviewedReceipt(environment, run, args[3], reviewed));
    }
    var count =
        switch (action) {
          case "preview" -> preview(file, reviewed);
          case "apply" -> apply(file, reviewed);
          default -> throw new IllegalArgumentException("Expected preview or apply");
        };
    return action + " matched " + count + " Support links for " + config.serverId();
  }

  private static boolean requiresFenceRun(String action) {
    return switch (action) {
      case "preview", "apply" -> false;
      case "authorize", "preview-retire", "retire" -> true;
      default -> throw new IllegalArgumentException("Unknown Support ticket reconciliation action");
    };
  }

  private static String runAuthorized(String action, Path file, ReviewedReceipt receipt) {
    var scope = receipt.environment().id() + "/" + receipt.links().server();
    if (action.equals("preview-retire")) {
      var count = StormDatabase.inspect(file, dsl -> SupportTicketRetirement.preview(dsl, receipt));
      return "preview-retire matched " + count + " legacy tickets for " + scope;
    }
    try (var database = StormDatabase.open(file)) {
      if (action.equals("authorize")) {
        database.write(dsl -> SupportTicketAuthority.authorize(dsl, receipt)).join();
        return "Support authority recorded for " + scope;
      }
      var count = database.write(dsl -> SupportTicketRetirement.retire(dsl, receipt)).join();
      return "retired " + count + " legacy tickets for " + scope;
    }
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
