package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.MembershipService;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.Membership;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.entity.Player;

/** Chat and both menu renderers share the same eligibility checks and saved notifications. */
final class MemberReviews {
  private final TownService towns;
  private final MembershipService members;
  private final MemberCommands commands;
  private final TownReview<PlayerRef> reviews;
  private final Map<UUID, Long> resolving = new HashMap<>();

  MemberReviews(TownService towns, MembershipService members, MemberCommands commands) {
    this.towns = towns;
    this.members = members;
    this.commands = commands;
    reviews = new TownReview<>(towns.settling(), this::apply);
  }

  static boolean visible(Player player, PlayerRef target) {
    var online = player.getServer().getPlayer(target.id());
    if (online != null) return PlayerVisibility.visibleTo(player, online);
    return !PlayerVisibility.hidden(target.id()) || player.hasPermission(PlayerVisibility.SEE);
  }

  /** Do not let a slow directory lookup replace a newer choice or reuse an old confirmation. */
  void resolve(Player actor, String name, Consumer<PlayerRef> selected) {
    var id = actor.getUniqueId();
    reviews.cancel(actor);
    var state = towns.settling().state();
    var initial = state.townOf(id);
    var token = towns.settling().clocks().random().nextLong();
    resolving.put(id, token);
    commands
        .names()
        .resolve(
            actor,
            name,
            target -> {
              if (!resolving.remove(id, token) || !actor.isOnline()) return;
              if (!state.townOf(id).equals(initial) || !visible(actor, target)) {
                TownReview.stale(actor);
                return;
              }
              selected.accept(target);
            },
            () -> resolving.remove(id, token));
  }

  void confirm(Player actor, String action) {
    reviews.chat(actor, action);
  }

  void cancel(Player actor) {
    resolving.remove(actor.getUniqueId());
    reviews.cancel(actor);
    actor.sendMessage(Notices.info(TownsCopy.landCancelled()));
  }

  List<Town> invitations(Player player) {
    return members.invitationsFor(player.getUniqueId());
  }

  void respond(Player actor, Town town, boolean accept, LandPrompt menu) {
    resolving.remove(actor.getUniqueId());
    if (!invitations(actor).contains(town)) {
      TownReview.stale(actor);
      return;
    }
    var details =
        accept ? TownsCopy.rosterJoinReview(town.name()) : TownsCopy.rosterDenyReview(town.name());
    var target = new PlayerRef(actor.getUniqueId(), actor.getName());
    reviews.show(
        actor,
        new TownReview.Selection<>(accept ? "accept" : "deny", town, target),
        Duration.ofSeconds(30),
        new TownReview.Prompt(menu, details, ""));
  }

  void preview(Player actor, String action, PlayerRef target, LandPrompt surface) {
    resolving.remove(actor.getUniqueId());
    reviews.cancel(actor);
    if (!visible(actor, target)) {
      TownReview.stale(actor);
      return;
    }
    var id = actor.getUniqueId();
    var state = towns.settling().state();
    var eligibility =
        switch (action) {
          case "invite" -> Membership.invite(id, target, state);
          case "kick" -> Membership.kick(id, target, state);
          case "promote" -> Membership.promote(id, target, state);
          case "demote" -> Membership.demote(id, target, state);
          case "transfer" -> Membership.transferable(id, target, state);
          default -> throw new IllegalArgumentException(action);
        };
    switch (eligibility) {
      case Result.Ok<Town, List<TownProblem>>(var _) ->
          show(
              actor,
              new TownReview.Selection<>(action, state.townOf(id).orElseThrow(), target),
              surface);
      case Result.Err<Town, List<TownProblem>>(var problems) ->
          problems.forEach(p -> actor.sendMessage(Notices.error(Explanations.explain(p))));
    }
  }

  private void show(Player actor, TownReview.Selection<PlayerRef> selection, LandPrompt surface) {
    var name = selection.value().name();
    var town = selection.town().name();
    var action = selection.action();
    var details =
        switch (action) {
          case "invite" -> TownsCopy.rosterInviteReview(name, town);
          case "kick" -> TownsCopy.rosterKickReview(name, town);
          case "promote" -> TownsCopy.rosterPromoteReview(name, town);
          case "demote" -> TownsCopy.rosterDemoteReview(name, town);
          case "transfer" -> TownsCopy.rosterTransferReview(town, name);
          default -> throw new IllegalArgumentException(action);
        };
    var transfer = "transfer".equals(action);
    var duration = transfer ? members.transferWindow() : Duration.ofSeconds(30);
    var hint =
        transfer
            ? TownsCopy.townTransferPrompt(town, name, Explanations.wait(duration))
            : TownsCopy.rosterHint(action);
    reviews.show(actor, selection, duration, new TownReview.Prompt(surface, details, hint));
  }

  private void apply(Player actor, TownReview.Selection<PlayerRef> selection) {
    var target = selection.value();
    if (!visible(actor, target)) {
      TownReview.stale(actor);
      return;
    }
    switch (selection.action()) {
      case "invite" -> commands.invite(actor, target);
      case "kick" -> commands.kick(actor, target);
      case "promote" -> commands.promote(actor, target);
      case "demote" -> commands.demote(actor, target);
      case "transfer" -> commands.transfer(actor, target);
      case "accept" -> commands.accept(actor, selection.town().name());
      case "deny" -> commands.deny(actor, selection.town().name());
      default -> throw new IllegalArgumentException(selection.action());
    }
  }
}
