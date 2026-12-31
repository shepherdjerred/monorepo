package com.shepherdjerred.thestorm.tickets.adapter.http;

import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.Reconciliation;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.StagedLink;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import java.util.UUID;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/** Reads the staged Support import receipt before any SQLite links are written. */
public final class SupportImportReceipt {

  private static final Pattern DIGEST = Pattern.compile("[0-9a-f]{64}");
  private static final int MAX_TICKETS = 5000;

  private SupportImportReceipt() {}

  /** The export tool records this only when the source backup carries the matching fence. */
  public static void requireFenceRun(String response, UUID run) {
    var envelope = SupportTicketJson.JSON.readTree(response);
    if (!run.toString().equals(text(envelope, "exportFenceRun"))) {
      throw new IllegalArgumentException(
          "Support import receipt belongs to a different export fence");
    }
  }

  public static Reconciliation read(
      String response, Environment environment, TicketConfig config, String reviewedDigest) {
    var document = SupportTicketJson.JSON.readTree(response);
    var receipt = document.path("result").path("data");
    if (!environment.id().equals(text(receipt, "environment"))
        || !config.serverId().equals(text(receipt, "server"))
        || !DIGEST.matcher(reviewedDigest).matches()
        || !reviewedDigest.equals(text(receipt, "digest"))) {
      throw new IllegalArgumentException(
          "Support import receipt does not match the reviewed server snapshot");
    }
    var count = receipt.path("ticketCount");
    var links = receipt.path("links");
    if (!count.isIntegralNumber()
        || !count.canConvertToInt()
        || !links.isArray()
        || !receipt.path("replayed").isBoolean()
        || count.intValue() != links.size()
        || links.size() > MAX_TICKETS) {
      throw new IllegalArgumentException("Support import receipt has incomplete ticket links");
    }
    return new Reconciliation(
        config.serverId(),
        links.valueStream().map(link -> staged(link, config.serverId())).toList());
  }

  private static StagedLink staged(JsonNode link, String server) {
    var number = link.path("legacyNumber");
    var created = link.path("createdMillis");
    if (!number.isIntegralNumber()
        || !number.canConvertToInt()
        || number.intValue() < 1
        || !created.isIntegralNumber()
        || !created.canConvertToLong()
        || created.longValue() < 0) {
      throw new IllegalArgumentException(
          "Invalid legacy ticket identity in Support import receipt");
    }
    var submissionId = text(link, "submissionId");
    var parsed = UUID.fromString(submissionId);
    if (!parsed.toString().equals(submissionId)) {
      throw new IllegalArgumentException("Invalid submission ID in Support import receipt");
    }
    return new StagedLink(
        new LegacyTicket(server, number.intValue(), created.longValue()),
        parsed,
        new CaseId(text(link, "caseId")));
  }

  private static String text(JsonNode object, String key) {
    var value = object.path(key);
    if (!value.isString()) {
      throw new IllegalArgumentException("Invalid Support import receipt");
    }
    return value.asString();
  }
}
