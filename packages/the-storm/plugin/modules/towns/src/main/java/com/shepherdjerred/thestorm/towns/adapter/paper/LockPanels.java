package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.adapter.paper.LockReviews.action;
import static com.shepherdjerred.thestorm.towns.adapter.paper.LockReviews.error;

import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockBatch;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.lock.LockSharing;
import com.shepherdjerred.thestorm.towns.domain.lock.LockType;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.entity.Player;

final class LockPanels {
  private final LockEdits edits;
  private final LockReviews reviews;
  private final TownsState towns;
  private final LockService service;
  private final Names names;

  LockPanels(LockEdits edits, TownsState towns, LockService service, Names names) {
    this.edits = edits;
    this.reviews = edits.reviews();
    this.towns = towns;
    this.service = service;
    this.names = names;
  }

  void home(Player player, Lock lock) {
    if (!LockBatch.editable(player.getUniqueId(), lock) || !edits.matches(lock)) {
      error(player, TownsCopy.workshopLook());
      return;
    }
    var choices = new ArrayList<Screen.Action>();
    choices.add(
        action(
            "onlyme",
            Material.IRON_DOOR,
            TownsCopy.workshopOnly(),
            viewer -> level(viewer, lock, "onlyme")));
    choices.add(
        action(
            "shared",
            Material.OAK_DOOR,
            TownsCopy.workshopShared(),
            viewer -> level(viewer, lock, "shared")));
    choices.add(
        action(
            "everyone",
            Material.OAK_SIGN,
            TownsCopy.workshopPublic(),
            viewer -> level(viewer, lock, "everyone")));
    if (!lock.sharing().onlyMe()) audiences(lock, choices);
    var copying = service.modes().get(player.getUniqueId()).persist();
    choices.add(
        action(
            "template",
            Material.WRITABLE_BOOK,
            copying ? TownsCopy.workshopStop() : TownsCopy.workshopPersist(),
            viewer -> edits.persist(viewer, Optional.of(lock))));
    choices.add(
        action(
            "room",
            Material.MAP,
            TownsCopy.workshopSeveral(),
            viewer -> settings(viewer, lock.blocks().iterator().next())));
    choices.add(action("undo", Material.CLOCK, TownsCopy.workshopUndo(), edits::undo));
    var mode =
        lock.sharing().onlyMe()
            ? "onlyme"
            : lock.options().type() == LockType.PUBLIC ? "everyone" : "shared";
    var description = summary(towns, lock.activeAt(service.now()));
    reviews.show(
        player,
        TownsCopy.workshopTitle(),
        LockReviews.protectedContent(description, Optional.of(mode)),
        choices);
  }

  private void audiences(Lock lock, List<Screen.Action> choices) {
    choices.add(
        action(
            "names",
            Material.PLAYER_HEAD,
            TownsCopy.workshopName(),
            viewer -> choose(viewer, lock)));
    choices.add(
        action(
            "friends",
            Material.POPPY,
            state(TownsCopy.workshopFriends(), lock.options().sharedWithFriends()),
            viewer -> group(viewer, lock, "friends", !lock.options().sharedWithFriends())));
    var group = lock.sharing().groups();
    if (LockPlacement.personal(towns, lock)) {
      if (lock.options().sharedWithTown() && group.town().isPresent()) {
        choices.add(
            action(
                "town",
                Material.BELL,
                TownsCopy.workshopRemoveTown(),
                viewer -> group(viewer, lock, "town", false)));
      }
      if (group.nation().isPresent()) {
        choices.add(
            action(
                "nation",
                Material.WHITE_BANNER,
                TownsCopy.workshopRemoveNation(),
                viewer -> group(viewer, lock, "nation", false)));
      }
      return;
    }
    townAndNation(lock, choices);
  }

  private void townAndNation(Lock lock, List<Screen.Action> choices) {
    var group = lock.sharing().groups();
    var ownTown = towns.townOf(lock.owner());
    if (ownTown.isPresent() || group.town().isPresent()) {
      var label =
          ownTown.filter(town -> town.isCamp()).isPresent()
              ? TownsCopy.workshopCamp()
              : TownsCopy.workshopTown();
      var enabled = lock.options().sharedWithTown() && group.town().isPresent();
      choices.add(
          action(
              "town",
              Material.BELL,
              state(label, enabled),
              viewer -> group(viewer, lock, "town", !enabled)));
      if (enabled) {
        choices.add(
            action(
                "townmove",
                Material.PISTON,
                state(TownsCopy.workshopMovers(), group.townMove()),
                viewer -> group(viewer, lock, "townmove", !group.townMove())));
      }
    }
    if (towns.nationOf(lock.owner()).isPresent() || group.nation().isPresent()) {
      choices.add(
          action(
              "nation",
              Material.WHITE_BANNER,
              state(TownsCopy.workshopNation(), group.nation().isPresent()),
              viewer -> group(viewer, lock, "nation", group.nation().isEmpty())));
    }
  }

  static String state(String label, boolean enabled) {
    return TownsCopy.workshopGroup(
        label, enabled ? TownsCopy.commonStateOn() : TownsCopy.commonStateOff());
  }

  void level(Player player, Lock lock, String mode) {
    var defaults = service.modes().get(player.getUniqueId());
    switch (mode) {
      case "onlyme" -> {
        var ids = lock.trusted().keySet();
        lookup(
            player,
            lock,
            ids,
            known -> {
              edits.setting(
                  player,
                  lock,
                  TownsCopy.workshopOnlyDetail(ids.size())
                      + "\n"
                      + String.join(", ", known.values()),
                  Lock::onlyMe);
            });
      }
      case "shared" -> {
        var town =
            towns
                .townIdOf(lock.owner())
                .filter(ignored -> defaults.defaultTown() && !LockPlacement.personal(towns, lock));
        var shared =
            lock.withSharing(lock.sharing().town(town, false))
                .withOptions(
                    lock.options()
                        .withType(LockType.PRIVATE, "")
                        .withShared(town.isPresent())
                        .withFriends(defaults.defaultFriends()));
        edits.setting(
            player,
            lock,
            TownsCopy.workshopSharedDetail() + "\n" + summary(towns, shared),
            ignored -> shared);
      }
      case "everyone" ->
          edits.setting(
              player,
              lock,
              TownsCopy.workshopPublicDetail(),
              value ->
                  value
                      .withSharing(
                          value.sharing().onlyMe()
                              ? LockSharing.DEFAULT.at(value.sharing().shape())
                              : value.sharing())
                      .withType(LockType.PUBLIC, ""));
      default -> throw new IllegalArgumentException("Unknown lock level " + mode);
    }
  }

  void group(Player player, Lock lock, String group, boolean enable) {
    if (enable && !group.equals("friends") && LockPlacement.personal(towns, lock)) {
      error(player, TownsCopy.workshopHomeGroup());
      return;
    }
    var town = towns.townIdOf(lock.owner());
    var nation = towns.nationOf(lock.owner());
    if (lock.sharing().onlyMe() || (enable && !allowed(lock, group))) {
      error(player, TownsCopy.workshopLook());
      return;
    }
    var next =
        switch (group) {
          case "friends" -> lock.withOptions(lock.options().withFriends(enable));
          case "town" ->
              lock.withOptions(lock.options().withShared(enable))
                  .withSharing(lock.sharing().town(enable ? town : Optional.empty(), false));
          case "townmove" ->
              lock.withSharing(lock.sharing().town(lock.sharing().groups().town(), enable));
          case "nation" ->
              lock.withSharing(lock.sharing().nation(enable ? nation : Optional.empty()));
          default -> throw new IllegalArgumentException(group);
        };
    var warning = enable && group.equals("townmove") ? TownsCopy.workshopSpill() + "\n" : "";
    edits.setting(player, lock, warning + summary(towns, next), ignored -> next);
  }

  private boolean allowed(Lock lock, String group) {
    var town = towns.townIdOf(lock.owner());
    return switch (group) {
      case "town" -> town.isPresent();
      case "townmove" ->
          new RoomEdit.Group(RoomEdit.Setting.MOVE, true, town).eligible(towns, lock);
      case "nation" -> towns.nationOf(lock.owner()).isPresent();
      case "friends" -> true;
      default -> throw new IllegalArgumentException("Unknown lock group " + group);
    };
  }

  private void lookup(
      Player player, Lock lock, Set<UUID> ids, Consumer<Map<UUID, String>> complete) {
    var _ =
        names
            .namesOf(ids)
            .whenComplete((known, failure) -> {
              if (!player.isOnline()) return;
              if (failure != null || known == null || !edits.matches(lock)) {
                error(player, TownsCopy.workshopStale());
                return;
              }
              complete.accept(known);
            });
  }

  private void choose(Player player, Lock lock) {
    var ids = new java.util.HashSet<>(lock.activeAt(service.now()).trusted().keySet());
    player.getServer().getOnlinePlayers().stream()
        .filter(player::canSee)
        .map(Player::getUniqueId)
        .filter(id -> !lock.ownedByPlayer(id))
        .forEach(ids::add);
    lookup(
        player,
        lock,
        ids,
        known -> {
          var choices =
              known.entrySet().stream()
                  .sorted(java.util.Map.Entry.comparingByValue(String.CASE_INSENSITIVE_ORDER))
                  .map(entry ->
                      action(
                          entry.getKey().toString(),
                          Material.PLAYER_HEAD,
                          entry.getValue(),
                          viewer ->
                              chooseRight(
                                  viewer, lock, new PlayerRef(entry.getKey(), entry.getValue()))))
                  .toList();
          if (choices.isEmpty())
            player.sendMessage(Notices.info(Notices.LOCKS, TownsCopy.workshopPick()));
          else reviews.show(player, TownsCopy.workshopName(), TownsCopy.workshopPick(), choices);
        });
  }

  private void chooseRight(Player player, Lock lock, PlayerRef target) {
    var choices = new ArrayList<Screen.Action>();
    var grants = lock.activeAt(service.now()).trusted();
    for (var grant : LockGrant.values()) {
      choices.add(
          action(
              grant.name(),
              Material.TRIPWIRE_HOOK,
              LockInvitation.label(grant),
              viewer -> chooseDuration(viewer, lock, target, grant)));
    }
    if (grants.containsKey(target.id())) {
      choices.add(
          action(
              "remove",
              Material.SHEARS,
              TownsCopy.workshopRemoves(),
              viewer ->
                  single(
                      viewer,
                      lock,
                      new LockInvitation(target, Optional.empty(), Optional.empty()))));
    }
    reviews.show(player, target.name(), TownsCopy.workshopMoveNote(), choices);
  }

  private void chooseDuration(Player player, Lock lock, PlayerRef target, LockGrant grant) {
    var choices = new ArrayList<Screen.Action>();
    for (var time : List.of(Duration.ofMinutes(30), Duration.ofDays(1))) {
      choices.add(
          action(
              time.toString(),
              Material.CLOCK,
              LockInvitation.time(time),
              viewer ->
                  single(
                      viewer,
                      lock,
                      new LockInvitation(target, Optional.of(grant), Optional.of(time)))));
    }
    choices.add(
        action(
            "keep",
            Material.PAPER,
            TownsCopy.workshopKeep(),
            viewer ->
                single(
                    viewer,
                    lock,
                    new LockInvitation(target, Optional.of(grant), Optional.empty()))));
    reviews.show(player, TownsCopy.workshopTimes(), LockInvitation.label(grant), choices);
  }

  void single(Player player, Lock lock, LockInvitation invite) {
    var center = lock.blocks().iterator().next();
    edits.single(player, lock, invite, List.of(more(invite, center)));
  }

  void settings(Player viewer, BlockPos center) {
    var choices = new ArrayList<Screen.Action>();
    var town = towns.townIdOf(viewer.getUniqueId());
    for (var setting : RoomEdit.Setting.values()) {
      if (setting != RoomEdit.Setting.FRIENDS && town.isEmpty()) continue;
      for (var enabled : List.of(true, false)) {
        var change = new RoomEdit.Group(setting, enabled, town);
        choices.add(
            action(
                setting.name() + enabled,
                enabled ? Material.LIME_DYE : Material.RED_DYE,
                change.label(),
                player -> area(player, change, center)));
      }
    }
    reviews.show(viewer, TownsCopy.workshopSeveral(), TownsCopy.workshopChooseGroup(), choices);
  }

  void setting(Player viewer, RoomEdit.Setting setting, boolean enabled, LockArea scope) {
    var change = new RoomEdit.Group(setting, enabled, towns.townIdOf(viewer.getUniqueId()));
    preview(viewer, change, scope);
  }

  private Screen.Action more(RoomEdit invite, BlockPos center) {
    return action(
        "area", Material.MAP, TownsCopy.workshopMore(), viewer -> area(viewer, invite, center));
  }

  void area(Player player, RoomEdit invite, BlockPos center) {
    var choices = new ArrayList<Screen.Action>();
    for (var kind : LockArea.Kind.values()) {
      for (var radius : kind == LockArea.Kind.RADIUS ? List.of(4, 8, 16, 32) : List.of(0)) {
        var area = new LockArea(kind, center, radius, false);
        choices.add(
            action(
                kind.name() + radius,
                Material.MAP,
                area.label(),
                viewer -> filter(viewer, invite, area)));
      }
    }
    reviews.show(player, TownsCopy.workshopArea(), invite.description(), choices);
  }

  void filter(Player player, RoomEdit invite, LockArea area) {
    var chests = new LockArea(area.kind(), area.center(), area.radius(), true);
    reviews.show(
        player,
        area.label(),
        invite.description(),
        List.of(
            action(
                "chests",
                Material.CHEST,
                TownsCopy.workshopChests(),
                viewer -> preview(viewer, invite, chests)),
            action(
                "all",
                Material.TRIPWIRE_HOOK,
                TownsCopy.workshopAll(),
                viewer -> preview(viewer, invite, area)),
            more(invite, area.center())));
  }

  void preview(Player player, RoomEdit invite, LockArea area) {
    edits.area(player, invite, area, List.of(more(invite, area.center())));
  }

  static String summary(TownsState towns, Lock lock) {
    var groups = new ArrayList<String>();
    groups.add(TownsCopy.workshopOwner());
    if (lock.sharing().onlyMe())
      return TownsCopy.workshopOnly() + " · " + TownsCopy.workshopOwner();
    if (lock.options().type() == LockType.PUBLIC) groups.add(TownsCopy.workshopPublic());
    if (lock.options().sharedWithFriends()) groups.add(TownsCopy.workshopFriends());
    LockPlacement.sharedTown(towns, lock)
        .flatMap(towns::town)
        .ifPresent(group -> groups.add(group.name()));
    if (!LockPlacement.personal(towns, lock)
        && lock.sharing().groups().nation().isPresent()
        && lock.sharing().groups().nation().equals(towns.nationOf(lock.owner())))
      groups.add(TownsCopy.workshopNation());
    return TownsCopy.workshopOpens(String.join(" · ", groups))
        + "\n"
        + TownsCopy.workshopInvites(lock.trusted().size())
        + (lock.options().sharedWithFriends() ? "\n" + TownsCopy.workshopFuture() : "")
        + (lock.sharing().groups().townMove() && LockPlacement.sharedTown(towns, lock).isPresent()
            ? "\n" + TownsCopy.workshopMoversDetail()
            : "");
  }
}
