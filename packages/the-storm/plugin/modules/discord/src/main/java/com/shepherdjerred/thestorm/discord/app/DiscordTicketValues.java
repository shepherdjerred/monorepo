package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.discord.domain.DiscordCopy;
import com.shepherdjerred.thestorm.discord.domain.DiscordText;
import com.shepherdjerred.thestorm.discord.domain.MessageTemplate;
import java.util.Map;

/** Values shared by the owner-facing ticket notification templates. */
final class DiscordTicketValues {
  private DiscordTicketValues() {}

  static String render(MessageTemplate template, TicketDetails ticket) {
    return template.render(from(ticket));
  }

  static Map<String, String> from(TicketDetails ticket) {
    return Map.of(
        "id",
        Long.toString(ticket.id()),
        "server",
        DiscordText.forDiscord(ticket.server()),
        "category",
        DiscordText.forDiscord(ticket.category()),
        "priority",
        DiscordText.forDiscord(ticket.priority()),
        "reporter",
        DiscordText.forDiscord(ticket.reporter()),
        "location",
        ticket
            .location()
            .map(DiscordTicketValues::place)
            .orElseGet(DiscordCopy::relayTicketNoLocation),
        "text",
        DiscordText.forDiscord(ticket.text()));
  }

  private static String place(TicketDetails.Location location) {
    return DiscordText.forDiscord(location.world())
        + " "
        + location.x()
        + ", "
        + location.y()
        + ", "
        + location.z();
  }
}
