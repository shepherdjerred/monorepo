package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.adapter.paper.LandPrompt.action;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.dialog.TextField;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.entity.Player;

final class TownRosterPanels {
  private final ModuleContext context;
  private final TownsState state;
  private final LandPrompt menu;
  private final MemberReviews reviews;
  private final TreasuryCommands treasury;
  private final Names names;
  private final Dialogs dialogs;
  private final Consumer<Player> parent;

  TownRosterPanels(
      ModuleContext context, TownsState state, TownCommands.Parts parts, Consumer<Player> parent) {
    this.context = context;
    this.state = state;
    this.parent = parent;
    menu = LandPrompt.menu(context);
    reviews = parts.members().reviews();
    treasury = parts.treasuryCommands();
    names = parts.members().names();
    dialogs = new Dialogs(names.server(), context.scheduler(), Duration.ofMinutes(2));
  }

  void incoming(Player actor, Consumer<Player> previous) {
    if (DelegatedCommand.active()) return;
    var actions = new ArrayList<Action>();
    for (var town : reviews.invitations(actor)) {
      actions.add(
          action(
              town.id().toString(),
              Material.OAK_DOOR,
              town.name(),
              viewer ->
                  menu.show(
                      viewer,
                      town.name(),
                      TownsCopy.rosterIncoming(),
                      List.of(
                          action(
                              "accept",
                              Material.LIME_DYE,
                              TownsCopy.rosterJoin(),
                              p -> reviews.respond(p, town, true, menu)),
                          action(
                              "deny",
                              Material.RED_DYE,
                              TownsCopy.rosterDeny(),
                              p -> reviews.respond(p, town, false, menu)),
                          back(parent)))));
    }
    var body = actions.isEmpty() ? TownsCopy.rosterEmpty() : TownsCopy.rosterIncoming();
    actions.add(back(previous));
    menu.show(actor, TownsCopy.peopleTitle(), body, actions);
  }

  void append(List<Action> actions, Town town, TownRole role) {
    if (role.manages())
      actions.add(
          action("invite", Material.NAME_TAG, TownsCopy.rosterInvite(), p -> invite(p, town)));
    actions.add(
        action("members", Material.PLAYER_HEAD, TownsCopy.rosterTitle(), p -> roster(p, town)));
    if (!town.isCamp())
      actions.add(
          action("treasury", Material.GOLD_INGOT, TownsCopy.rosterTreasury(), p -> bank(p, town)));
  }

  private boolean current(Player actor, Town town) {
    if (!actor.isOnline() || DelegatedCommand.active()) return false;
    if (state.townOf(actor.getUniqueId()).filter(town::equals).isPresent()) return true;
    TownReview.stale(actor);
    return false;
  }

  private static Action back(Consumer<Player> previous) {
    return action("back", Material.ARROW, TownsCopy.peopleBack(), previous);
  }

  private void invite(Player actor, Town town) {
    if (!current(actor, town)) return;
    var actions = new ArrayList<Action>();
    actions.add(
        action("name", Material.WRITABLE_BOOK, TownsCopy.peopleSearch(), p -> lookup(p, town)));
    actor.getServer().getOnlinePlayers().stream()
        .filter(candidate -> PlayerVisibility.visibleTo(actor, candidate))
        .filter(candidate -> state.townOf(candidate.getUniqueId()).isEmpty())
        .map(candidate -> new PlayerRef(candidate.getUniqueId(), candidate.getName()))
        .sorted(Comparator.comparing(PlayerRef::name))
        .map(ref ->
            action(
                ref.id().toString(),
                Material.PLAYER_HEAD,
                ref.name(),
                viewer -> review(viewer, town, "invite", ref)))
        .forEachOrdered(actions::add);
    actions.add(back(parent));
    menu.show(
        actor, TownsCopy.rosterInvite(), TownsCopy.peoplePick("/town invite <player>"), actions);
  }

  private void lookup(Player actor, Town town) {
    dialogs.text(
        actor,
        new DialogText(TownsCopy.peopleSearch(), TownsCopy.peopleLookup(), TownsCopy.peopleNext()),
        new TextField(TownsCopy.settingsTrustPlayer(), "", 36),
        raw -> {
          if (raw.isBlank() || !current(actor, town)) return;
          reviews.resolve(actor, raw.strip(), ref -> review(actor, town, "invite", ref));
        });
  }

  private void review(Player actor, Town town, String action, PlayerRef target) {
    if (current(actor, town)) reviews.preview(actor, action, target, menu);
  }

  private void roster(Player actor, Town town) {
    if (!current(actor, town)) return;
    var _ =
        names
            .namesOf(town.members().keySet())
            .whenCompleteAsync(
                (accounts, error) -> {
                  if (!current(actor, town)) return;
                  if (error != null) {
                    actor.sendMessage(Notices.error(TownsCopy.townInfoLookupFailed()));
                    return;
                  }
                  var actions = new ArrayList<Action>();
                  town.members().keySet().stream()
                      .map(id -> new PlayerRef(id, Objects.requireNonNull(accounts.get(id))))
                      .filter(ref -> MemberReviews.visible(actor, ref))
                      .sorted(Comparator.comparing(PlayerRef::name))
                      .map(ref ->
                          action(
                              ref.id().toString(),
                              Material.PLAYER_HEAD,
                              label(town, ref),
                              viewer -> member(viewer, town, ref)))
                      .forEachOrdered(actions::add);
                  actions.add(back(parent));
                  menu.show(actor, TownsCopy.rosterTitle(), TownsCopy.rosterList(), actions);
                },
                context.scheduler().mainThread());
  }

  private static String label(Town town, PlayerRef ref) {
    var role =
        switch (town.roleOf(ref.id()).orElseThrow()) {
          case OWNER -> TownsCopy.commonRoleMayor();
          case ASSISTANT -> TownsCopy.commonRoleSteward();
          case MEMBER -> TownsCopy.rosterMember();
        };
    return TownsCopy.rosterLabel(ref.name(), role);
  }

  private void member(Player actor, Town town, PlayerRef target) {
    if (!current(actor, town) || !MemberReviews.visible(actor, target)) return;
    var viewer = town.roleOf(actor.getUniqueId()).orElseThrow();
    var role = town.roleOf(target.id()).orElseThrow();
    var actions = new ArrayList<Action>();
    if (viewer == TownRole.OWNER && !town.isCamp() && role != TownRole.OWNER) {
      boolean promote = role == TownRole.MEMBER;
      var rank = promote ? "promote" : "demote";
      actions.add(
          action(
              rank,
              Material.GOLDEN_HELMET,
              promote ? TownsCopy.rosterPromote() : TownsCopy.rosterDemote(),
              p -> review(p, town, rank, target)));
      actions.add(
          action(
              "transfer",
              Material.BELL,
              TownsCopy.rosterTransfer(),
              p -> review(p, town, "transfer", target)));
    }
    if (viewer.outranks(role))
      actions.add(
          action(
              "kick",
              Material.RED_DYE,
              TownsCopy.rosterKick(),
              p -> review(p, town, "kick", target)));
    actions.add(back(p -> roster(p, town)));
    menu.show(actor, TownsCopy.rosterTitle(), label(town, target), actions);
  }

  private void bank(Player actor, Town town) {
    if (!current(actor, town)) return;
    treasury.read(
        actor,
        town,
        balance -> {
          var actions = new ArrayList<Action>();
          actions.add(
              action(
                  "deposit",
                  Material.EMERALD,
                  TownsCopy.rosterDeposit(),
                  p -> amount(p, town, "deposit")));
          if (town.roleOf(actor.getUniqueId()).orElseThrow().manages())
            actions.add(
                action(
                    "withdraw",
                    Material.GOLD_INGOT,
                    TownsCopy.rosterWithdraw(),
                    p -> amount(p, town, "withdraw")));
          actions.add(back(parent));
          menu.show(actor, TownsCopy.rosterTreasury(), treasury.balanceText(balance), actions);
        });
  }

  private void amount(Player actor, Town town, String direction) {
    if (!current(actor, town)) return;
    var rows = new ArrayList<Action>();
    for (long amount : List.of(10L, 100L, 500L, 1500L)) {
      var text = Long.toString(amount);
      rows.add(action(text, Material.GOLD_NUGGET, text, p -> preview(p, town, direction, text)));
    }
    var title =
        "withdraw".equals(direction) ? TownsCopy.rosterWithdraw() : TownsCopy.rosterDeposit();
    rows.add(
        action(
            "custom",
            Material.WRITABLE_BOOK,
            TownsCopy.rosterCustom(),
            p ->
                dialogs.text(
                    p,
                    new DialogText(title, TownsCopy.rosterChoose(), TownsCopy.peopleNext()),
                    new TextField(TownsCopy.rosterAmount(), "", 19),
                    raw -> preview(p, town, direction, raw))));
    rows.add(back(p -> bank(p, town)));
    menu.show(actor, title, TownsCopy.rosterChoose(), rows);
  }

  private void preview(Player actor, Town town, String action, String text) {
    if (!current(actor, town)) return;
    try {
      treasury.preview(actor, action, Long.parseLong(text.strip()), menu);
    } catch (NumberFormatException invalid) {
      actor.sendMessage(Notices.error(TownsCopy.rosterInvalid()));
    }
  }
}
