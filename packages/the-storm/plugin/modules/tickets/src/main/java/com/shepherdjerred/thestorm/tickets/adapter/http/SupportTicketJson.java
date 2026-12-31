package com.shepherdjerred.thestorm.tickets.adapter.http;

import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.Case;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseProgress;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.Message;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.MessageKind;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.MessageText;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.Receipt;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.State;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Decodes the requester projection of the shared Support contract. */
final class SupportTicketJson {
  static final JsonMapper JSON = JsonMapper.builder().build();

  private SupportTicketJson() {}

  static Optional<Receipt> receipt(JsonNode response) {
    var deleted = response.path("deleted");
    if (deleted.isBoolean() && deleted.booleanValue()) return Optional.empty();
    var version = response.path("revision");
    if (!version.isIntegralNumber() || !version.canConvertToInt()) {
      throw invalid();
    }
    return Optional.of(new Receipt(caseId(response), version.intValue()));
  }

  static List<Case> history(JsonNode response) {
    return array(response).valueStream().map(SupportTicketJson::ticket).toList();
  }

  static Case ticket(JsonNode row) {
    return new Case(
        caseId(row),
        string(row, "title"),
        new CaseProgress(
            state(string(row, "state")),
            Instant.parse(string(row, "createdAt")),
            Instant.parse(string(row, "updatedAt"))),
        array(row.path("messages")).valueStream().map(SupportTicketJson::message).toList());
  }

  private static CaseId caseId(JsonNode row) {
    return new CaseId(string(row, "id"));
  }

  private static State state(String value) {
    return switch (value) {
      case "needs-reply" -> State.NEEDS_REPLY;
      case "investigating" -> State.INVESTIGATING;
      case "waiting-on-customer" -> State.WAITING_ON_CUSTOMER;
      case "resolved" -> State.RESOLVED;
      default -> throw invalid();
    };
  }

  private static Message message(JsonNode row) {
    var kind =
        switch (string(row, "kind")) {
          case "inbound" -> MessageKind.INBOUND;
          case "reply" -> MessageKind.REPLY;
          default -> throw invalid();
        };
    return new Message(
        string(row, "id"),
        kind,
        new MessageText(string(row, "author"), string(row, "body")),
        Instant.parse(string(row, "createdAt")));
  }

  private static String string(JsonNode object, String key) {
    var value = object.path(key);
    if (!value.isString()) throw invalid();
    return value.asString();
  }

  private static JsonNode array(JsonNode value) {
    if (!value.isArray()) throw invalid();
    return value;
  }

  static ObjectNode nativeFile(
      Environment environment, LegacyTicket reservation, String requester, TicketDraft draft) {
    var input =
        JSON.createObjectNode()
            .put("environment", environment.id())
            .put("server", reservation.server())
            .put("ticketNumber", reservation.number())
            .put("createdMillis", reservation.createdMillis())
            .put("reporter", draft.reporter().toString())
            .put("requester", requester)
            .put("category", draft.category().id())
            .put("summary", draft.summary());
    draft
        .location()
        .ifPresent(location ->
            input
                .putObject("location")
                .put("world", location.world())
                .put("x", location.x())
                .put("y", location.y())
                .put("z", location.z()));
    return input;
  }

  static IllegalStateException invalid() {
    return new IllegalStateException("Invalid Support requester response");
  }
}
