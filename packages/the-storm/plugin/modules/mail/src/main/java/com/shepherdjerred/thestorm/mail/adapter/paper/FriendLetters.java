package com.shepherdjerred.thestorm.mail.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.MessagingPolicy;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.app.Letters;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/**
 * {@code /mail friends <text>}: one letter to every friend, online or not. Chat's mute, blank and
 * repeat rules run once for the text and its ignore and identity rules per friend; the sender's
 * interval is spent once; mailbox space is checked per friend. The reply lists who got the letter
 * and who did not, without saying why a friend refused it or whether anyone is online or vanished.
 */
final class FriendLetters {
  private static final String CANNOT_RECEIVE = "cannot receive letters";
  private static final String MAILBOX_FULL = "mailbox full";

  /** A friend's letter availability, resolved before the batch is checked. */
  private record Mailbox(UUID id, boolean lettersEnabled, boolean identityEnabled) {}

  private final ModuleContext context;
  private final Letters letters;
  private final Letters.Limits limits;
  private final MainThreadCallbacks callbacks;

  FriendLetters(
      ModuleContext context,
      Letters letters,
      Letters.Limits limits,
      MainThreadCallbacks callbacks) {
    this.context = context;
    this.letters = letters;
    this.limits = limits;
    this.callbacks = callbacks;
  }

  void send(Player actor, String text) {
    var friends = context.services().find(Friends.class);
    if (friends.isEmpty()) {
      actor.sendMessage(Component.text("Friends are not available."));
      return;
    }
    var ids = List.copyOf(friends.orElseThrow().friendsOf(actor.getUniqueId()));
    if (ids.isEmpty()) {
      actor.sendMessage(
          Component.text("You have no friends to mail. Add some with /friend add <player>."));
      return;
    }
    callbacks.complete(
        actor, mailboxes(ids), resolved -> check(actor, friends.orElseThrow(), resolved, text));
  }

  private CompletableFuture<List<Mailbox>> mailboxes(List<UUID> ids) {
    var gameplay = context.services().require(ManagedGameplay.class);
    var pending =
        ids.stream()
            .map(id ->
                gameplay
                    .enabled(ManagedGameplay.LETTERS, id)
                    .thenCombine(
                        gameplay.enabled(ManagedGameplay.IDENTITY, id),
                        (letters, identity) -> new Mailbox(id, letters, identity)))
            .toList();
    CompletableFuture<List<Mailbox>> all = CompletableFuture.completedFuture(List.of());
    for (var mailbox : pending)
      all =
          all.thenCombine(
              mailbox,
              (resolved, next) -> {
                var grown = new ArrayList<>(resolved);
                grown.add(next);
                return List.copyOf(grown);
              });
    return all;
  }

  private void check(Player actor, Friends friends, List<Mailbox> resolved, String text) {
    var skipped = new ArrayList<Skipped>();
    var open = new ArrayList<Mailbox>();
    for (var mailbox : resolved) {
      if (mailbox.lettersEnabled()) open.add(mailbox);
      else skipped.add(new Skipped(mailbox.id(), CANNOT_RECEIVE));
    }
    var verdict =
        context
            .services()
            .require(MessagingPolicy.class)
            .letterToMany(
                new MessagingPolicy.BatchAttempt(
                    new MessagingPolicy.Author(
                        actor.getUniqueId(),
                        actor.getName(),
                        actor.hasPermission("thestorm.chat.staff"),
                        actor.hasPermission("thestorm.chat.bypass")),
                    text,
                    limits.maxLength(),
                    open.stream()
                        .map(mailbox ->
                            new MessagingPolicy.Addressee(mailbox.id(), mailbox.identityEnabled()))
                        .toList()));
    switch (verdict) {
      case Result.Err<MessagingPolicy.BatchVerdict, String>(var error) ->
          actor.sendMessage(Component.text(error));
      case Result.Ok<MessagingPolicy.BatchVerdict, String>(var accepted) -> {
        accepted.refused().forEach(id -> skipped.add(new Skipped(id, CANNOT_RECEIVE)));
        write(actor, friends, accepted, skipped);
      }
    }
  }

  private void write(
      Player actor, Friends friends, MessagingPolicy.BatchVerdict accepted, List<Skipped> skipped) {
    if (accepted.deliverable().isEmpty()) {
      report(actor, friends, List.of(), skipped);
      return;
    }
    var now = context.time().instant();
    var batch =
        accepted.deliverable().stream()
            .map(recipient ->
                new Letters.Letter(
                    newId(),
                    actor.getUniqueId(),
                    actor.getName(),
                    recipient,
                    accepted.text(),
                    now,
                    false))
            .toList();
    callbacks.committed(
        actor,
        letters.sendMany(batch, limits),
        result -> {
          switch (result) {
            case Result.Err<Letters.Delivery, String>(var error) ->
                actor.sendMessage(Component.text(error));
            case Result.Ok<Letters.Delivery, String>(var delivery) -> {
              var all = new ArrayList<>(skipped);
              delivery.mailboxFull().forEach(id -> all.add(new Skipped(id, MAILBOX_FULL)));
              if (!delivery.delivered().isEmpty())
                context
                    .services()
                    .require(MessagingPolicy.class)
                    .delivered(actor.getUniqueId(), accepted.text());
              notifyRecipients(actor, delivery.delivered());
              if (actor.isOnline()) report(actor, friends, delivery.delivered(), all);
            }
          }
        });
  }

  private void notifyRecipients(Player actor, List<UUID> delivered) {
    for (var recipient : delivered) {
      var online = context.plugin().getServer().getPlayer(recipient);
      if (online != null)
        online.sendMessage(Component.text("A letter from " + actor.getName() + " arrived. /mail"));
    }
  }

  private void report(Player actor, Friends friends, List<UUID> delivered, List<Skipped> skipped) {
    if (delivered.isEmpty()) {
      actor.sendMessage(Component.text("None of your friends can receive that letter."));
    } else {
      actor.sendMessage(
          Component.text(
              "Letter sent to " + names(friends, delivered) + " (" + delivered.size() + ")."));
    }
    if (!skipped.isEmpty())
      actor.sendMessage(
          Component.text(
              "Not delivered to: "
                  + skipped.stream()
                      .map(entry -> name(friends, entry.id()) + " (" + entry.reason() + ")")
                      .sorted(String.CASE_INSENSITIVE_ORDER)
                      .collect(Collectors.joining(", "))
                  + "."));
  }

  private String names(Friends friends, List<UUID> ids) {
    return ids.stream()
        .map(id -> name(friends, id))
        .sorted(String.CASE_INSENSITIVE_ORDER)
        .collect(Collectors.joining(", "));
  }

  private String name(Friends friends, UUID id) {
    return friends
        .knownName(id)
        .orElseGet(() -> {
          var online = context.plugin().getServer().getPlayer(id);
          return online == null ? "a friend" : online.getName();
        });
  }

  private UUID newId() {
    return new UUID(
        (context.random().nextLong() & 0xffffffffffff0fffL) | 0x4000L,
        (context.random().nextLong() & 0x3fffffffffffffffL) | 0x8000000000000000L);
  }

  private record Skipped(UUID id, String reason) {}
}
