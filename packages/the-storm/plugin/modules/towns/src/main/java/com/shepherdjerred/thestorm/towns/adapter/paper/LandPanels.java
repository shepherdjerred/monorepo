package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.adapter.paper.LandPrompt.action;
import static com.shepherdjerred.thestorm.towns.adapter.paper.TownCommands.chunkOf;

import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.dialog.TextField;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit.Action;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter.Rule;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** The same reviewed land, rules and nation actions for every Storm screen renderer. */
final class LandPanels {
  record Targets(
      TownCommands commands,
      TownSettingsMenus settings,
      ExpansionCommands expansion,
      NationCommands nations) {}

  private final TownService service;
  private final TownsState state;
  private final Targets targets;
  private final TownPeoplePanels people;
  private final ClaimHelpers helpers;
  private final LandPrompt prompt;
  private final Dialogs dialogs;

  LandPanels(TownService service, Names names, Targets targets) {
    this.service = service;
    state = service.settling().state();
    this.targets = targets;
    var context = targets.settings().context;
    people = new TownPeoplePanels(context, service, targets.commands().parts(), this::town);
    prompt = LandPrompt.menu(context);
    helpers = new ClaimHelpers(service, targets.commands(), prompt, this::claim);
    dialogs = new Dialogs(names.server(), context.scheduler(), java.time.Duration.ofMinutes(2));
  }

  void town(Player player) {
    var own = state.townOf(player.getUniqueId());
    var actions = new ArrayList<Screen.Action>();
    actions.add(action("claim", Material.MAP, TownsCopy.landClaim(), this::claim));
    actions.add(action("people", Material.PLAYER_HEAD, TownsCopy.landPeople(), people::open));
    if (own.isPresent() && !own.orElseThrow().isCamp()) {
      actions.add(action("rules", Material.BELL, TownsCopy.landGovernance(), this::presets));
      actions.add(
          action("nation", Material.GLOBE_BANNER_PATTERN, TownsCopy.landNation(), this::nation));
    }
    actions.add(
        action(
            "settings",
            Material.COMPARATOR,
            TownsCopy.landTownOptions(),
            targets.settings()::town));
    prompt.show(
        player,
        TownsCopy.landTown(),
        own.map(Town::name).orElseGet(TownsCopy::settingsStartCamp),
        actions);
  }

  private Screen.Action back() {
    return action("back", Material.ARROW, TownsCopy.landGoBack(), this::town);
  }

  void claim(Player player) {
    var chunk = chunkOf(player);
    var shown = state.claimAt(chunk);
    var actions = new ArrayList<Screen.Action>();
    if (shown.isEmpty()) {
      actions.add(
          action(
              "one",
              Material.GRASS_BLOCK,
              TownsCopy.landClaimHere(),
              p -> targets.expansion().preview(p, 0, prompt)));
      actions.add(
          action(
              "outpost",
              Material.BEACON,
              TownsCopy.landOutpost(),
              p -> targets.expansion().outpost(p, prompt)));
    }
    actions.add(action("radius", Material.MAP, TownsCopy.landRadius(), this::radius));
    actions.add(
        action(
            "borders", Material.COMPASS, TownsCopy.landBorders(), targets.commands()::showBorders));
    shown
        .filter(c -> state.townIdOf(player.getUniqueId()).filter(c.townId()::equals).isPresent())
        .ifPresent(c -> held(player, c, actions));
    actions.add(
        action(
            "settings",
            Material.COMPARATOR,
            TownsCopy.landClaimOptions(),
            targets.settings()::claim));
    actions.add(back());
    var bound =
        actions.stream()
            .map(a ->
                new Screen.Action(
                    a.id(),
                    a.icon(),
                    a.label(),
                    p -> {
                      if (!chunk.equals(chunkOf(p)) || !shown.equals(state.claimAt(chunk)))
                        stale(p);
                      else a.onSelect().accept(p);
                    }))
            .toList();
    prompt.show(
        player,
        TownsCopy.landHere(chunk.world(), chunk.x(), chunk.z()),
        TownsCopy.landClaimHelp(),
        bound);
  }

  private void held(
      Player player,
      com.shepherdjerred.thestorm.towns.domain.land.Claim c,
      List<Screen.Action> actions) {
    actions.add(
        action(
            "inspect", Material.SPYGLASS, TownsCopy.visitorTitle(), p -> helpers.open(p, c, true)));
    if (c.resident().filter(player.getUniqueId()::equals).isPresent())
      actions.add(
          action(
              "helpers",
              Material.PLAYER_HEAD,
              TownsCopy.helperTitle(),
              p -> helpers.open(p, c, false)));
    if (c.resident().isEmpty())
      actions.add(
          action(
              "home",
              Material.RED_BED,
              TownsCopy.landHome(),
              p -> reviewHere(p, TownsCopy.landHomeReview(), targets.commands()::personalHere)));
    if (c.resident().filter(player.getUniqueId()::equals).isPresent())
      actions.add(
          action(
              "shared",
              Material.CAMPFIRE,
              TownsCopy.landShared(),
              p -> reviewHere(p, TownsCopy.landShareReview(), targets.commands()::sharedHere)));
    if (state.manages(player.getUniqueId(), c.townId())) {
      if (c.resident().isEmpty()) zoneActions(actions);
      actions.add(action("bulk", Material.WRITABLE_BOOK, TownsCopy.landBulk(), this::bulk));
      actions.add(
          action(
              "release",
              Material.SHEARS,
              TownsCopy.landRelease(),
              p -> reviewHere(p, TownsCopy.landReleaseReview(), targets.commands()::unclaimHere)));
    }
  }

  private void zoneActions(List<Screen.Action> actions) {
    var governance = targets.expansion().governance();
    actions.add(
        action(
            "lot",
            Material.OAK_SIGN,
            TownsCopy.landLot(),
            p -> governance.zone(p, LandZone.LOT, prompt)));
    actions.add(
        action(
            "reserve",
            Material.IRON_BARS,
            TownsCopy.landReserve(),
            p -> governance.zone(p, LandZone.RESERVED, prompt)));
    actions.add(
        action(
            "open",
            Material.OAK_FENCE_GATE,
            TownsCopy.landOpen(),
            p -> governance.zone(p, LandZone.OPEN, prompt)));
  }

  private void reviewHere(Player player, String question, Consumer<Player> change) {
    var chunk = chunkOf(player);
    var shown = state.claimAt(chunk);
    var expires = service.settling().clocks().time().instant().plusSeconds(30);
    prompt.confirm(
        player,
        question,
        p -> {
          if (!chunk.equals(chunkOf(p))
              || !shown.equals(state.claimAt(chunk))
              || !service.settling().clocks().time().instant().isBefore(expires)) stale(p);
          else change.accept(p);
        },
        this::claim);
  }

  private static void stale(Player player) {
    player.sendMessage(Notices.error(TownsCopy.expansionExpired()));
  }

  private void radius(Player player) {
    int max = service.land().policy().maxRadius();
    var chunk = chunkOf(player);
    var help = TownsCopy.landRadiusHelp(max);
    dialogs.text(
        player,
        new DialogText(TownsCopy.landRadius(), help, TownsCopy.landShow()),
        new TextField(TownsCopy.landRadiusLabel(), "1", 3),
        input -> {
          if (!chunkOf(player).equals(chunk)) {
            stale(player);
            return;
          }
          if (!input.matches("[0-9]{1,3}") || Integer.parseInt(input) > max) {
            player.sendMessage(Notices.error(help));
            return;
          }
          targets.expansion().preview(player, Integer.parseInt(input), prompt);
        });
  }

  private void bulk(Player player) {
    var entries = new ArrayList<Screen.Action>();
    for (var flag : ClaimFlag.values()) {
      var label = Explanations.flagName(flag);
      entries.add(
          action(
              flag.name(),
              Material.PAPER,
              label,
              p ->
                  prompt.show(
                      p,
                      label,
                      TownsCopy.landBulkTitle(),
                      List.of(
                          action(
                              "enable",
                              Material.LIME_DYE,
                              TownsCopy.landOn(),
                              v -> targets.expansion().access().bulk(v, flag, true, prompt)),
                          action(
                              "disable",
                              Material.GRAY_DYE,
                              TownsCopy.landOff(),
                              v -> targets.expansion().access().bulk(v, flag, false, prompt)),
                          action("back", Material.ARROW, TownsCopy.landBack(), this::bulk)))));
    }
    entries.add(back());
    prompt.show(player, TownsCopy.landBulk(), TownsCopy.landBulkTitle(), entries);
  }

  private void presets(Player player) {
    var id = state.townIdOf(player.getUniqueId());
    if (id.isEmpty()) {
      stale(player);
      return;
    }
    var selected = state.charter(id.orElseThrow());
    var governance = targets.expansion().governance();
    var actions = new ArrayList<Screen.Action>();
    for (var preset : TownCharter.Preset.values()) {
      String name =
          switch (preset) {
            case STANDARD -> TownsCopy.governanceStandard();
            case PLANNED -> TownsCopy.governancePlanned();
            case TOGETHER -> TownsCopy.governanceTogether();
          };
      actions.add(
          action(
              preset.name(),
              Material.WRITABLE_BOOK,
              name,
              p -> governance.settings(p, preset.charter(), prompt)));
    }
    actions.add(
        action(
            "change",
            Material.COMPARATOR,
            TownsCopy.landRules(),
            p -> rules(p, id.orElseThrow(), selected)));
    actions.add(back());
    prompt.show(player, TownsCopy.landGovernance(), TownsCopy.landPresetInfo(), actions);
  }

  private void rules(Player player, UUID town, TownCharter shown) {
    var actions = new ArrayList<Screen.Action>();
    for (var rule : Rule.values()) {
      actions.add(
          action(
              rule.name(),
              Material.PAPER,
              ruleName(rule),
              p -> {
                var current = GovernanceCommands.answer(shown, rule);
                prompt.show(
                    p,
                    ruleName(rule),
                    TownsCopy.landCurrentQuestion(current),
                    List.of(
                        action(
                            "toggle",
                            Material.LEVER,
                            TownsCopy.landShow(),
                            v -> {
                              if (state.townIdOf(v.getUniqueId()).filter(town::equals).isEmpty()
                                  || !shown.equals(state.charter(town))) {
                                stale(v);
                                return;
                              }
                              targets
                                  .expansion()
                                  .governance()
                                  .settings(
                                      v, shown.with(rule, !shown.enabled().contains(rule)), prompt);
                            }),
                        back()));
              }));
    }
    actions.add(back());
    prompt.show(player, TownsCopy.landRules(), TownsCopy.landRulesHelp(), actions);
  }

  private static String ruleName(Rule rule) {
    return switch (rule) {
      case EXPANSION -> TownsCopy.landRuleExpansion();
      case LOTS -> TownsCopy.landRuleLots();
      case OUTSIDERS -> TownsCopy.landRuleOutsiders();
      case VISITORS -> TownsCopy.landRuleVisitors();
      case FRIENDS -> TownsCopy.landRuleFriends();
      case DOORS -> TownsCopy.landRuleDoors();
      case STORAGE -> TownsCopy.landRuleStorage();
    };
  }

  void nation(Player player) {
    var town = state.townOf(player.getUniqueId());
    if (town.isEmpty() || town.orElseThrow().isCamp()) {
      player.sendMessage(Notices.error(TownsCopy.nationMayor()));
      return;
    }
    var id = town.orElseThrow().id();
    var nation = state.land().nations().of(id);
    var actions = new ArrayList<Screen.Action>();
    if (town.orElseThrow().owner().equals(player.getUniqueId())) {
      if (nation.isEmpty()) {
        actions.add(
            action(
                "create",
                Material.WHITE_BANNER,
                TownsCopy.landFound(),
                p -> name(p, Action.CREATE, TownsCopy.landFound())));
        for (var invited : state.land().nations().invitations(id)) {
          actions.add(
              action(
                  "join_" + invited.id(),
                  Material.EMERALD,
                  TownsCopy.landJoin(invited.name()),
                  p -> targets.nations().preview(p, Action.JOIN, invited.name(), prompt)));
        }
      } else if (nation.orElseThrow().lead().equals(id)) {
        leadership(actions);
      } else {
        if (nation.orElseThrow().successor().filter(id::equals).isPresent())
          actions.add(
              action(
                  "accept",
                  Material.EMERALD,
                  TownsCopy.landAccept(),
                  p -> targets.nations().preview(p, Action.ACCEPT, "", prompt)));
        actions.add(
            action(
                "leave",
                Material.OAK_DOOR,
                TownsCopy.landLeave(),
                p -> targets.nations().preview(p, Action.LEAVE, "", prompt)));
      }
    }
    actions.add(back());
    var summary =
        nation
            .map(n ->
                TownsCopy.nationMembers(
                    n.name(),
                    state.town(n.lead()).orElseThrow().name(),
                    n.towns().stream()
                        .map(member -> state.town(member).orElseThrow().name())
                        .sorted()
                        .collect(java.util.stream.Collectors.joining(", "))))
            .orElseGet(TownsCopy::nationNone);
    prompt.show(
        player, TownsCopy.landNation(), summary + " " + TownsCopy.landNationHelp(), actions);
  }

  private void leadership(List<Screen.Action> actions) {
    actions.add(
        action(
            "invite",
            Material.PAPER,
            TownsCopy.landInvite(),
            p -> name(p, Action.INVITE, TownsCopy.landInvite())));
    actions.add(
        action(
            "transfer",
            Material.GOLDEN_HELMET,
            TownsCopy.landTransfer(),
            p -> name(p, Action.TRANSFER, TownsCopy.landTransfer())));
    actions.add(
        action(
            "remove",
            Material.SHEARS,
            TownsCopy.landRemove(),
            p -> name(p, Action.REMOVE, TownsCopy.landRemove())));
    actions.add(
        action(
            "dissolve",
            Material.RED_DYE,
            TownsCopy.landDissolve(),
            p -> targets.nations().preview(p, Action.DISSOLVE, "", prompt)));
  }

  private void name(Player player, Action action, String title) {
    dialogs.text(
        player,
        new DialogText(
            title,
            action == Action.CREATE ? TownsCopy.landNationName() : TownsCopy.landTownName(),
            TownsCopy.landShow()),
        new TextField(TownsCopy.landName(), "", 32),
        input -> targets.nations().preview(player, action, input.strip(), prompt));
  }
}
