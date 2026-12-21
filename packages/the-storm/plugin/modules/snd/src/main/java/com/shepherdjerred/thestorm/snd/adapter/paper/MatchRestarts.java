package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.snd.app.JoinGate;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.app.MatchRestart;
import com.shepherdjerred.thestorm.snd.app.SealedParticipants;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/**
 * Starting a new match once only bots are left fighting: {@code /snd restart} and the fallen's
 * "Start new match" item. A fallen human member or a watcher stops the match, and every fallen
 * human and watcher joins the next lobby through the queues {@code /snd join} already uses. The
 * offer follows the match: the item appears and goes as the last living human dies, leaves or comes
 * back, and watchers, who cannot use items in spectator mode, are told with a clickable line. With
 * the restart flag off nothing is offered and the command refuses. Main thread only.
 */
final class MatchRestarts {

  /** The command the item, the hints and the refusals all point to. */
  static final String COMMAND = "/snd restart";

  private final MatchRunner runner;
  private final Watchers watchers;
  private final Spectating spectating;
  private final PaperContext context;
  private final JoinGate gate;
  private boolean offering;

  /**
   * What a new start needs.
   *
   * @param runner the match
   * @param watchers who watches it, and the queues for the next one
   * @param spectating the fallen's items
   * @param context the main thread and the sealed worlds
   * @param gate the managed join flag
   */
  record Parts(
      MatchRunner runner,
      Watchers watchers,
      Spectating spectating,
      PaperContext context,
      JoinGate gate) {}

  MatchRestarts(Parts parts) {
    this.runner = parts.runner();
    this.watchers = parts.watchers();
    this.spectating = parts.spectating();
    this.context = parts.context();
    this.gate = parts.gate();
  }

  /**
   * {@code /snd restart} and the item: the join flag decides off the main thread, then the sealed
   * worlds, then the match.
   */
  void request(Player player) {
    context.onMain(
        gate.allows(player.getUniqueId()),
        allowed -> {
          if (!allowed) {
            Texts.error(player, "Search and Destroy is not open to you yet.");
            return;
          }
          if (!player.isOnline()) {
            return;
          }
          if (outside(player)) {
            Texts.error(player, "Leave the sealed world before starting a new match.");
            return;
          }
          restart(player).ifPresent(message -> Texts.error(player, message));
        },
        "evaluate the rwf join flag for " + player.getName() + "'s restart");
  }

  /** Stops the match for {@code player} and queues everyone out of it, or says why not. */
  Optional<String> restart(Player player) {
    if (!runner.ready()) {
      return Optional.of("The match is still being prepared; try again in a moment.");
    }
    var match = runner.match();
    var requester =
        MatchRestart.requester(
            match,
            new CombatantId.Human(player.getUniqueId()),
            watchers.watching(player.getUniqueId()));
    var refusal =
        MatchRestart.check(runner.features().restart(), runner.showcase(), match, requester)
            .map(Texts::describe);
    if (refusal.isPresent()) {
      return refusal;
    }
    var fallen = fallenHumans();
    var watching = watchingPlayers();
    var told = player.getName() + " started a new match.";
    fallen.forEach(one -> Texts.info(one, told));
    watching.forEach(one -> Texts.info(one, told));
    // Queued while still in the match's world, before the stop restores them.
    fallen.forEach(watchers::queueForNext);
    var stopped = runner.handle(new MatchEvent.Stop()).map(Texts::describe);
    if (stopped.isPresent()) {
      return stopped;
    }
    for (var watcher : watching) {
      watchers
          .watchThenJoin(watcher)
          .ifPresentOrElse(
              message -> Texts.error(watcher, message),
              () -> Texts.info(watcher, "You will join the next game."));
    }
    context
        .logger()
        .info(
            "rwf match {} restarted by {} with no human left fighting",
            match.matchId(),
            player.getName());
    return Optional.empty();
  }

  /**
   * After every step: when the match starts or stops offering a new start, the human ghosts gain or
   * lose the item, and the fallen and the watchers are told it is open.
   */
  void onTransition(MatchNotification notification) {
    var now = offered();
    if (now == offering) {
      return;
    }
    offering = now;
    spectating.offerRestart(now);
    if (!now) {
      return;
    }
    var hint = hint();
    fallenHumans().forEach(one -> one.sendMessage(hint));
    watchingPlayers().forEach(one -> one.sendMessage(hint));
  }

  /** Whether the match offers a new start now, whoever asks. */
  private boolean offered() {
    return runner.ready()
        && MatchRestart.offered(runner.features().restart(), runner.showcase(), runner.match())
            .isEmpty();
  }

  /** "No player is left fighting." with a button that runs the command. */
  private static Component hint() {
    var button =
        Component.text("[" + Texts.RESTART_ITEM + "]", NamedTextColor.GREEN)
            .clickEvent(ClickEvent.runCommand(COMMAND))
            .hoverEvent(HoverEvent.showText(Component.text(SndCopy.restartHintHover())));
    return HouseStyle.info(
        Texts.LABEL,
        Component.text(SndCopy.restartHintIntro())
            .append(button)
            .append(Component.text(SndCopy.restartHintCommand(COMMAND))));
  }

  /** The online human members who have fallen. */
  private List<Player> fallenHumans() {
    var out = new ArrayList<Player>();
    for (var member : runner.match().members()) {
      if (!member.id().isBot() && !member.alive()) {
        runner.entity(member.id()).ifPresent(out::add);
      }
    }
    return out;
  }

  private List<Player> watchingPlayers() {
    var out = new ArrayList<Player>();
    for (var id : watchers.watchers()) {
      var player = context.server().getPlayer(id);
      if (player != null) {
        out.add(player);
      }
    }
    return out;
  }

  /** Creative and other sealed worlds stay out. The lobby and maps may still play. */
  private boolean outside(Player player) {
    var world = player.getWorld();
    return SealedParticipants.blocked(context.sealed().isSealed(world), context.ours(world));
  }
}
