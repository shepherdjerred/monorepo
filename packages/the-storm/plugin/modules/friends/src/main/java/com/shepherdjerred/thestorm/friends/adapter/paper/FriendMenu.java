package com.shepherdjerred.thestorm.friends.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.friends.app.FriendService;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Player-backed menu actions hold UUIDs even when the selected nickname changes. */
record FriendMenu(FriendService service, FriendReviews reviews, Services services) {
  int open(Player actor) {
    var book = service.book();
    var id = actor.getUniqueId();
    var targets = new LinkedHashSet<UUID>();
    book.incomingRequests(id).forEach(request -> targets.add(request.sender()));
    book.outgoingRequests(id).forEach(request -> targets.add(request.recipient()));
    targets.addAll(book.friendsOf(id));
    var server = actor.getServer();
    server.getOnlinePlayers().stream()
        .filter(Humans::isHuman)
        .filter(player -> PlayerVisibility.visibleTo(actor, player))
        .map(Player::getUniqueId)
        .filter(other -> !id.equals(other))
        .forEach(targets::add);
    var items = new ArrayList<Action>();
    for (var target : targets) {
      var name =
          Optional.ofNullable(server.getPlayer(target))
              .filter(player -> PlayerVisibility.visibleTo(actor, player))
              .map(player -> String.join(" · ", PlayerHandles.names(player)))
              .orElseGet(() -> FriendText.name(book, target));
      var label = label(id, target, name);
      items.add(
          action(target.toString(), Material.PLAYER_HEAD, label, player -> choose(player, target)));
    }
    items.add(action("settings", Material.COMPARATOR, FriendsCopy.menuSettings(), this::settings));
    show(
        actor,
        new Screen(
            Component.text(FriendsCopy.label()), Component.text(FriendsCopy.menuIntro()), items));
    return 1;
  }

  private String label(UUID actor, UUID other, String name) {
    var book = service.book();
    if (book.requested(other, actor)) return FriendsCopy.menuPending(name);
    if (book.requested(actor, other)) return FriendsCopy.menuOutgoing(name);
    if (book.areFriends(actor, other)) return FriendsCopy.menuFriend(name);
    return FriendsCopy.menuReview(name);
  }

  private void choose(Player actor, UUID other) {
    var book = service.book();
    var id = actor.getUniqueId();
    var items = new ArrayList<Action>();
    if (book.requested(other, id)) {
      items.add(
          action(
              "review",
              Material.BOOK,
              FriendsCopy.reviewNext(),
              player -> reviews.begin(player, other, FriendService.Action.ACCEPT)));
      items.add(
          action(
              "deny",
              Material.RED_DYE,
              FriendsCopy.menuDeny(),
              player -> reviews.deny(player, other)));
    } else if (book.requested(id, other)) {
      items.add(
          action(
              "renew",
              Material.BOOK,
              FriendsCopy.menuRenew(),
              player -> reviews.begin(player, other, FriendService.Action.ADD)));
      items.add(
          action(
              "withdraw",
              Material.RED_DYE,
              FriendsCopy.reviewRevoke(),
              player -> reviews.begin(player, other, FriendService.Action.REMOVE)));
    } else if (book.areFriends(id, other)) {
      items.add(
          action(
              "access",
              Material.BOOK,
              FriendsCopy.menuAccess(),
              player -> reviews.access(player, other)));
      items.add(
          action(
              "remove",
              Material.RED_DYE,
              FriendsCopy.reviewStop(),
              player -> reviews.begin(player, other, FriendService.Action.REMOVE)));
    } else {
      reviews.begin(actor, other, FriendService.Action.ADD);
      return;
    }
    show(
        actor,
        new Screen(Component.text(FriendText.name(book, other)), Component.empty(), items, back()));
  }

  private void settings(Player actor) {
    var current = service.book().settings(actor.getUniqueId());
    show(
        actor,
        new Screen(
            Component.text(FriendsCopy.menuSettings()),
            Component.text(FriendsCopy.menuTeleportDetail()),
            List.of(
                toggle(
                    "notify",
                    current.notifyOnline(),
                    FriendsCopy.menuNotify(state(current.notifyOnline()))),
                toggle(
                    "tpa", current.tpaAuto(), FriendsCopy.menuTeleport(state(current.tpaAuto()))),
                toggle(
                    "suggestions",
                    current.suggestions(),
                    FriendsCopy.menuSuggestions(state(current.suggestions())))),
            back()));
  }

  private Optional<Action> back() {
    return Optional.of(action("back", Material.ARROW, FriendsCopy.reviewBack(), this::open));
  }

  private static Action toggle(String name, boolean on, String label) {
    return action(
        name,
        on ? Material.LIME_DYE : Material.GRAY_DYE,
        label,
        player -> player.performCommand("friend settings " + name + (on ? " off" : " on")));
  }

  private static String state(boolean enabled) {
    return enabled ? FriendsCopy.settingsStateOn() : FriendsCopy.settingsStateOff();
  }

  private static Action action(String id, Material icon, String label, Consumer<Player> select) {
    return new Action(id, icon, Component.text(label), select);
  }

  private void show(Player actor, Screen screen) {
    services
        .find(StormScreens.class)
        .ifPresentOrElse(
            renderer -> renderer.open(actor, screen),
            () -> FriendText.info(actor, FriendsCopy.menuDisabled()));
  }
}
