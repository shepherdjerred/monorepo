package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.towns.app.Settling;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.lang.ref.WeakReference;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import org.bukkit.entity.Player;

/**
 * A chat confirmation cannot approve a closed menu. Buttons retain the exact ticket they showed.
 */
final class TownReview<T> {
  record Selection<T>(String action, Town town, T value) {}

  private record Window(long serial, Instant end, boolean menu) {}

  private record Pending<T>(
      Selection<T> selection, Set<Claim> claims, Window window, WeakReference<Player> session) {}

  private final Settling settling;
  private final Map<UUID, Pending<T>> pending = new HashMap<>();

  void cancel(Player player) {
    pending.remove(player.getUniqueId());
  }

  void show(Player player, Selection<T> selection, Duration duration, Prompt prompt) {
    if (!player.isOnline() || DelegatedCommand.active()) return;
    var id = player.getUniqueId();
    var now = settling.clocks().time().instant();
    pending.values().removeIf(it -> !now.isBefore(it.window().end()));
    var window =
        new Window(
            settling.clocks().random().nextLong(),
            now.plus(duration),
            prompt.surface().context().isPresent());
    var ticket =
        new Pending<>(selection, claims(selection.town()), window, new WeakReference<>(player));
    pending.put(id, ticket);
    player.sendMessage(Notices.info(prompt.details()));
    if (window.menu()) {
      prompt
          .surface()
          .confirm(
              player,
              prompt.details(),
              actor -> consume(actor, ticket),
              actor -> pending.remove(id, ticket));
    } else {
      player.sendMessage(Notices.info(prompt.hint()));
    }
  }

  record Prompt(LandPrompt surface, String details, String hint) {}

  private Set<Claim> claims(Town town) {
    return Set.copyOf(settling.state().claimsOf(town.id()));
  }

  private final BiConsumer<Player, Selection<T>> apply;

  TownReview(Settling settling, BiConsumer<Player, Selection<T>> apply) {
    this.settling = settling;
    this.apply = apply;
  }

  void chat(Player actor, String action) {
    var ticket = pending.get(actor.getUniqueId());
    if (ticket == null || ticket.window().menu() || !ticket.selection().action().equals(action)) {
      stale(actor);
      return;
    }
    consume(actor, ticket);
  }

  private void consume(Player actor, Pending<T> ticket) {
    var id = actor.getUniqueId();
    if (DelegatedCommand.active() || !pending.remove(id, ticket)) {
      stale(actor);
      return;
    }
    var viewer = ticket.session().get();
    var town = ticket.selection().town();
    if (viewer == null
        || !viewer.isOnline()
        || !actor.isOnline()
        || !settling.clocks().time().instant().isBefore(ticket.window().end())
        || settling.isPlayerBusy(id)
        || settling.state().town(town.id()).filter(town::equals).isEmpty()
        || !ticket.claims().equals(claims(town))) {
      stale(actor);
      return;
    }
    apply.accept(actor, ticket.selection());
  }

  static void stale(Player player) {
    player.sendMessage(Notices.error(TownsCopy.accessStale()));
  }
}
