package com.shepherdjerred.thestorm.tickets.adapter.discord;

import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.DmCategory;
import com.shepherdjerred.thestorm.discord.app.TicketDetails;
import com.shepherdjerred.thestorm.tickets.app.TicketEvent;
import com.shepherdjerred.thestorm.tickets.app.TicketService;
import com.shepherdjerred.thestorm.tickets.app.TicketSnapshot;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/**
 * Sends the owner a Discord DM with the full ticket when one is filed, escalated, reopened or
 * triaged. Claims and resolutions are staff's own actions and send nothing. Nothing reaches the
 * public channel. Best effort: failures are logged, never thrown.
 */
public final class TicketDiscordPosts {

  private final DiscordRelay relay;
  private final PlayerDirectory players;
  private final ComponentLogger logger;

  public TicketDiscordPosts(DiscordRelay relay, PlayerDirectory players, ComponentLogger logger) {
    this.relay = relay;
    this.players = players;
    this.logger = logger;
  }

  /** Sends {@code event} to the owner once the reporter's name resolves. */
  public void post(TicketEvent event) {
    var ticket = event.ticket();
    switch (event) {
      case TicketEvent.Opened _ -> send(ticket, relay::onTicketOpened);
      case TicketEvent.Escalated _ -> send(ticket, relay::onTicketEscalated);
      case TicketEvent.Reopened _ -> send(ticket, relay::onTicketReopened);
      case TicketEvent.Triaged _ -> {
        var evidence = ticket.triage().orElseThrow().evidence();
        send(ticket, details -> relay.onTicketTriaged(details, evidence));
      }
      case TicketEvent.Replied _ -> replyNotice(ticket);
      case TicketEvent.Claimed _, TicketEvent.Resolved _ -> {
        // Staff did this themselves; the owner needs no message.
      }
    }
  }

  private void replyNotice(TicketSnapshot ticket) {
    try {
      relay.notifyPlayer(
          ticket.reporter(),
          DmCategory.TICKET_REPLIES,
          "There is a reply on ticket #"
              + ticket.id()
              + ". Read it in game with `/ticket view "
              + ticket.id()
              + "`.");
    } catch (RuntimeException failure) {
      logger.error(Component.text("tickets: sending a reporter reply notice failed"), failure);
    }
  }

  private void send(TicketSnapshot ticket, Consumer<TicketDetails> notify) {
    var _ =
        reporterName(players, ticket, logger)
            .thenAccept(name -> notify.accept(details(ticket, name)))
            .exceptionally(failure -> {
              logger.error(Component.text("tickets: sending a ticket to Discord failed"), failure);
              return null;
            });
  }

  /** The reporter's last known name. An unavailable name still lets the ticket reach the owner. */
  static CompletableFuture<String> reporterName(
      PlayerDirectory players, TicketSnapshot ticket, ComponentLogger logger) {
    if (TicketService.SYSTEM_REPORTER.equals(ticket.reporter())) {
      return CompletableFuture.completedFuture(TicketService.SYSTEM_REPORTER_NAME);
    }
    return players
        .byId(ticket.reporter())
        .thenApply(found -> found.map(KnownPlayer::lastName).orElse(PlayerNames.UNKNOWN))
        .exceptionally(failure -> {
          logger.warn(
              Component.text(
                  "tickets: reporter lookup for ticket #"
                      + ticket.id()
                      + " failed; sending without their name"),
              failure);
          return PlayerNames.UNKNOWN;
        });
  }

  static TicketDetails details(TicketSnapshot ticket, String reporter) {
    return new TicketDetails(
        ticket.id(),
        ticket.server(),
        ticket.categoryId(),
        ticket.priorityId(),
        reporter,
        ticket.summary(),
        ticket
            .location()
            .map(at -> new TicketDetails.Location(at.world(), at.x(), at.y(), at.z())));
  }
}
