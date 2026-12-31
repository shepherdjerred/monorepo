package com.shepherdjerred.thestorm.tickets.adapter.http;

import com.shepherdjerred.thestorm.tickets.adapter.http.SupportStaffTicketClient.Case;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportStaffTicketClient.CaseDetail;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportStaffTicketClient.Message;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportStaffTicketClient.MessageAuthor;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportStaffTicketClient.MessageContent;
import com.shepherdjerred.thestorm.tickets.domain.Ticket;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketLocation;
import com.shepherdjerred.thestorm.tickets.domain.TicketPriority;
import com.shepherdjerred.thestorm.tickets.domain.TicketStatus;
import com.shepherdjerred.thestorm.tickets.domain.Triage;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

final class SupportStaffTicketJson {
  private SupportStaffTicketJson() {}

  static List<Case> queue(JsonNode response, String server) {
    if (!text(response, "view").equals("queue")) throw SupportTicketJson.invalid();
    return array(response, "tickets").valueStream().map(row -> ticket(row, server)).toList();
  }

  static Optional<CaseDetail> thread(JsonNode response, String server, long id) {
    if (!text(response, "view").equals("ticket")) throw SupportTicketJson.invalid();
    var row = response.required("ticket");
    if (row.isNull()) return Optional.empty();
    var ticket = ticket(row, server);
    if (ticket.ticket().id() != id) throw SupportTicketJson.invalid();
    return Optional.of(
        new CaseDetail(
            ticket,
            array(row, "messages").valueStream().map(SupportStaffTicketJson::message).toList()));
  }

  private static Case ticket(JsonNode row, String server) {
    var source = row.required("ticket");
    if (!text(source, "server").equals(server)) throw SupportTicketJson.invalid();
    var support = row.required("support");
    var receipt = SupportTicketJson.receipt(support).orElseThrow(SupportTicketJson::invalid);
    var owner = optionalText(support, "owner");
    var claimer = owner.flatMap(SupportStaffTicketJson::playerOwner);
    var ticket =
        new Ticket(
            integer(source, "id"),
            UUID.fromString(text(source, "reporter")),
            TicketCategory.fromId(text(source, "category")),
            status(text(row, "staffStatus"), text(support, "state"), claimer),
            casePriority(text(support, "priority")),
            text(source, "summary"),
            location(source),
            Instant.ofEpochMilli(integer(source, "created_ms")),
            Instant.ofEpochMilli(integer(support, "updatedMillis")),
            claimer,
            triage(row),
            server);
    return new Case(ticket, receipt, owner);
  }

  private static Optional<UUID> playerOwner(String owner) {
    try {
      var id = UUID.fromString(owner);
      return id.toString().equalsIgnoreCase(owner) ? Optional.of(id) : Optional.empty();
    } catch (IllegalArgumentException ignored) {
      return Optional.empty();
    }
  }

  private static TicketStatus status(String nativeStatus, String state, Optional<UUID> owner) {
    var status = TicketStatus.fromId(nativeStatus);
    return switch (state) {
      case "resolved" -> TicketStatus.RESOLVED;
      case "needs-reply", "investigating", "waiting-on-customer" ->
          switch (status) {
            case RESOLVED -> TicketStatus.OPEN;
            case CLAIMED -> owner.isPresent() ? status : TicketStatus.OPEN;
            case OPEN, ESCALATED -> status;
          };
      default -> throw SupportTicketJson.invalid();
    };
  }

  private static TicketPriority casePriority(String value) {
    return switch (value) {
      case "low" -> TicketPriority.LOW;
      case "normal" -> TicketPriority.NORMAL;
      case "high", "urgent" -> TicketPriority.URGENT;
      default -> throw SupportTicketJson.invalid();
    };
  }

  private static Optional<TicketLocation> location(JsonNode row) {
    return optionalText(row, "world")
        .map(world ->
            new TicketLocation(
                world,
                Math.toIntExact(integer(row, "x")),
                Math.toIntExact(integer(row, "y")),
                Math.toIntExact(integer(row, "z"))));
  }

  private static Optional<Triage> triage(JsonNode row) {
    var entry = row.required("triage");
    if (entry.isNull()) return Optional.empty();
    var duplicates =
        array(row, "duplicateNumbers").valueStream().map(SupportStaffTicketJson::integer).toList();
    return Optional.of(
        new Triage(
            TicketPriority.fromId(text(entry, "priority")),
            duplicates,
            text(entry, "evidence"),
            text(entry, "draft_reply"),
            Instant.ofEpochMilli(integer(entry, "at_ms"))));
  }

  private static Message message(JsonNode row) {
    var number = row.required("legacyNumber");
    var sequence = Math.toIntExact(integer(row, "sequence"));
    var id = number.isNull() ? (long) Integer.MAX_VALUE + sequence : integer(number);
    var visibility = row.required("staffOnly");
    if (!visibility.isBoolean()) throw SupportTicketJson.invalid();
    var author =
        new MessageAuthor(optionalText(row, "authorId").map(UUID::fromString), text(row, "author"));
    var content =
        new MessageContent(
            visibility.booleanValue(),
            text(row, "body"),
            Instant.ofEpochMilli(integer(row, "createdMillis")));
    return new Message(id, sequence, author, content);
  }

  private static String text(JsonNode row, String name) {
    var value = row.required(name);
    if (!value.isString()) throw SupportTicketJson.invalid();
    return value.asString();
  }

  private static Optional<String> optionalText(JsonNode row, String name) {
    return row.required(name).isNull() ? Optional.empty() : Optional.of(text(row, name));
  }

  private static long integer(JsonNode row, String name) {
    return integer(row.required(name));
  }

  private static long integer(JsonNode value) {
    if (!value.isIntegralNumber() || !value.canConvertToLong()) throw SupportTicketJson.invalid();
    return value.longValue();
  }

  private static JsonNode array(JsonNode row, String name) {
    var value = row.required(name);
    if (!value.isArray()) throw SupportTicketJson.invalid();
    return value;
  }
}
