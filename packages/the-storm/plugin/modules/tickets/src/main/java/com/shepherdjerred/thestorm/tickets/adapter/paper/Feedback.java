package com.shepherdjerred.thestorm.tickets.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketError;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;

/** The tickets module's replies, in the house style. */
final class Feedback {

  static final String LABEL = "Tickets";

  private Feedback() {}

  static Component info(String message) {
    return HouseStyle.info(LABEL, Component.text(message));
  }

  static Component success(String message) {
    return HouseStyle.success(LABEL, Component.text(message));
  }

  static Component error(String message) {
    return HouseStyle.error(LABEL, Component.text(message));
  }

  /**
   * What the reporter reads once ticket {@code id} is filed. Feedback thanks them and points at the
   * Discord #feedback channel, where other players can weigh in; problem reports say when no staff
   * are online to see them now.
   */
  static List<Component> filed(long id, TicketCategory category, boolean staffOnline) {
    var replies = new ArrayList<Component>();
    var followUp = " Anything to add? /ticket comment " + id + " <text>";
    if (category == TicketCategory.FEEDBACK) {
      replies.add(success("Thanks! Feedback #" + id + " sent privately to staff." + followUp));
      replies.add(
          info("To talk it over with other players, post in #feedback on Discord (/discord)."));
      return replies;
    }
    replies.add(success("Ticket #" + id + " opened and sent privately to staff." + followUp));
    if (!staffOnline) {
      replies.add(info("No staff are online right now; they will reply when they can."));
    }
    return replies;
  }

  /** What to tell the sender when an operation fails this way. */
  static String describe(TicketError error) {
    return switch (error) {
      case TICKET_NOT_FOUND -> "No ticket has that id.";
      case ILLEGAL_TRANSITION -> "That ticket cannot move that way from here.";
    };
  }
}
