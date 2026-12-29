package com.shepherdjerred.thestorm.friends.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Area;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Impact;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.friends.app.FriendService;
import com.shepherdjerred.thestorm.friends.app.FriendService.Review;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import java.util.ArrayList;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;

/** Typed commands and both screen renderers bind the same actor, target and one-use review. */
public final class FriendReviews implements Listener {
  private final FriendService service;
  private final Services services;
  private final Executor main;

  public FriendReviews(FriendService service, Services services, Executor main) {
    this.service = service;
    this.services = services;
    this.main = main;
  }

  @EventHandler
  public void quit(PlayerQuitEvent event) {
    service.cancel(event.getPlayer().getUniqueId());
  }

  void begin(Player actor, UUID other, FriendService.Action action) {
    var name = FriendText.name(service.book(), other);
    switch (service.review(actor.getUniqueId(), other, action)) {
      case Result.Err<Review, FriendProblem>(var error) -> refused(actor, other, error);
      case Result.Ok<Review, FriendProblem>(var review) -> {
        var screen = overview(review, name);
        actor.sendMessage(
            FriendText.info(
                screen
                    .title()
                    .appendNewline()
                    .append(AccessText.summary(review, name, Optional.empty()).combined())));
        FriendText.info(actor, FriendsCopy.reviewControlsHint(review.code()));
        actor.sendMessage(
            Component.text(AccessText.approval(review.plan().change()))
                .clickEvent(ClickEvent.runCommand("/friend confirm " + review.code())));
        show(actor, screen);
      }
    }
  }

  private Screen overview(Review review, String name) {
    var initial =
        review.plan().impact().effects().stream()
            .filter(e ->
                e.basis() == com.shepherdjerred.thestorm.core.players.FriendAccess.Basis.FRIEND)
            .map(e -> e.scope().area())
            .min(Area::compareTo)
            .orElse(Area.HOME);
    return screen(review, name, Optional.of(initial));
  }

  private Screen screen(Review review, String name, Optional<Area> selected) {
    var actions = new ArrayList<Action>();
    var code = review.code();
    if (selected.isEmpty()) {
      actions.add(
          button(
              "confirm",
              Material.LIME_DYE,
              AccessText.approval(review.plan().change()),
              viewer -> confirm(viewer, code)));
    } else {
      categories(review, name, actions);
      var area = selected.orElseThrow();
      if (review.plan().impact().effects().stream().anyMatch(e -> e.scope().area() == area)) {
        actions.add(
            button(
                "places",
                Material.SPYGLASS,
                FriendsCopy.reviewPlaces(),
                viewer -> details(viewer, review, name, area)));
      }
      actions.add(
          button(
              "next",
              Material.BOOK,
              FriendsCopy.reviewNext(),
              viewer -> show(viewer, screen(review, name, Optional.empty()))));
    }
    actions.add(
        button(
            "cancel",
            Material.RED_DYE,
            FriendsCopy.reviewCancel(),
            viewer -> cancel(viewer, code)));
    return new Screen(
        Component.text(AccessText.title(review.plan().change(), name)),
        AccessText.summary(review, name, selected),
        actions,
        selected.isEmpty() ? Optional.of(back(review, name)) : Optional.empty());
  }

  private void categories(Review review, String name, java.util.List<Action> actions) {
    if (!(review.plan().change() instanceof FriendChange.Withdrawn)) {
      for (var area : Area.values()) {
        if (area == Area.CAMP
            && review.plan().impact().effects().stream().noneMatch(e -> e.scope().area() == area))
          continue;
        var icon =
            switch (area) {
              case HOME -> Material.OAK_DOOR;
              case CAMP -> Material.CAMPFIRE;
              case TOWN -> Material.MAP;
              case LOCK -> Material.CHEST;
            };
        actions.add(
            button(
                area.name(),
                icon,
                AccessText.category(review.plan().impact(), area),
                viewer -> show(viewer, screen(review, name, Optional.of(area)))));
      }
    }
  }

  private Action back(Review review, String name) {
    return button(
        "back",
        Material.ARROW,
        FriendsCopy.reviewBack(),
        viewer -> show(viewer, overview(review, name)));
  }

  private void details(Player viewer, Review review, String name, Area area) {
    if (service.current(viewer.getUniqueId(), review.code()).isEmpty()) {
      FriendText.error(viewer, FriendsCopy.errorStale());
      return;
    }
    var rows = new ArrayList<Action>();
    for (var effect : review.plan().impact().effects()) {
      if (effect.scope().area() != area) continue;
      var line = AccessText.detail(effect);
      rows.add(
          button(
              "row-" + rows.size(), Material.PAPER, line, player -> FriendText.info(player, line)));
    }
    show(
        viewer,
        new Screen(
            Component.text(AccessText.category(review.plan().impact(), area)),
            Component.text(name),
            rows,
            Optional.of(back(review, name))));
  }

  private static Action button(String id, Material icon, String label, Consumer<Player> select) {
    return new Action(id, icon, Component.text(label), select);
  }

  private void show(Player actor, Screen screen) {
    services.find(StormScreens.class).ifPresent(screens -> screens.open(actor, screen));
  }

  int inspect(Player actor, String code) {
    service
        .current(actor.getUniqueId(), code)
        .ifPresentOrElse(
            review -> lines(actor, review.plan().impact()),
            () -> FriendText.error(actor, FriendsCopy.errorStale()));
    return 1;
  }

  void access(Player actor, UUID other) {
    var name = FriendText.name(service.book(), other);
    if (!service.book().areFriends(actor.getUniqueId(), other)) {
      FriendText.error(actor, FriendsCopy.errorNotFriends(name));
      return;
    }
    FriendText.info(actor, FriendsCopy.reviewAccess(name));
    services
        .find(com.shepherdjerred.thestorm.core.players.FriendAccess.class)
        .flatMap(access -> access.project(actor.getUniqueId(), other))
        .ifPresentOrElse(
            impact -> lines(actor, impact), () -> FriendText.error(actor, FriendsCopy.errorBusy()));
  }

  private static void lines(Player actor, Impact impact) {
    if (impact.effects().isEmpty()) FriendText.info(actor, FriendsCopy.reviewNone());
    for (var effect : impact.effects()) FriendText.info(actor, AccessText.detail(effect));
  }

  int cancel(Player actor, String code) {
    if (service.current(actor.getUniqueId(), code).isEmpty()) {
      FriendText.error(actor, FriendsCopy.errorStale());
      return 0;
    }
    service.cancel(actor.getUniqueId());
    FriendText.info(actor, FriendsCopy.reviewCancelled());
    return 1;
  }

  int confirm(Player actor, String code) {
    var review = service.current(actor.getUniqueId(), code);
    if (review.isEmpty()) {
      FriendText.error(actor, FriendsCopy.errorStale());
      return 0;
    }
    dispatch(actor, review.orElseThrow().other(), service.confirm(actor.getUniqueId(), code));
    return 1;
  }

  void deny(Player actor, UUID other) {
    dispatch(actor, other, service.deny(actor.getUniqueId(), other));
  }

  private void dispatch(
      Player actor, UUID target, Result<FriendService.Outcome, FriendProblem> result) {
    switch (result) {
      case Result.Ok<FriendService.Outcome, FriendProblem>(var outcome) -> {
        var _ =
            outcome
                .saved()
                .whenCompleteAsync(
                    (ok, failure) -> {
                      if (failure == null) announce(actor, target, outcome.change());
                      else if (actor.isOnline())
                        FriendText.error(actor, FriendsCopy.errorSaveFailed());
                    },
                    main);
      }
      case Result.Err<FriendService.Outcome, FriendProblem>(var error) ->
          refused(actor, target, error);
    }
  }

  private void refused(Player actor, UUID other, FriendProblem problem) {
    FriendText.error(actor, FriendText.describe(problem, FriendText.name(service.book(), other)));
    if (problem instanceof FriendProblem.SenderReview) {
      Optional.ofNullable(actor.getServer().getPlayer(other))
          .ifPresent(sender -> FriendText.info(sender, FriendsCopy.reviewRenew(actor.getName())));
    }
  }

  private void announce(Player actor, UUID target, FriendChange change) {
    var shown = FriendText.name(service.book(), target);
    var online = Optional.ofNullable(actor.getServer().getPlayer(target));
    if (online.isEmpty()
        && (change instanceof FriendChange.Requested
            || change instanceof FriendChange.Befriended)) {
      services
          .find(com.shepherdjerred.thestorm.core.players.Recap.class)
          .ifPresent(recap ->
              recap.friendship(
                  actor.getUniqueId(), target, change instanceof FriendChange.Requested));
    }
    switch (change) {
      case FriendChange.Requested _ -> {
        FriendText.success(actor, FriendsCopy.requestSent(shown));
        online.ifPresent(recipient -> recipient.sendMessage(FriendText.request(actor.getName())));
      }
      case FriendChange.Befriended _ -> {
        FriendText.success(actor, FriendsCopy.friendshipAdded(shown));
        FriendText.info(actor, FriendsCopy.reviewReceipt(shown));
        online.ifPresent(other ->
            FriendText.success(other, FriendsCopy.friendshipAcceptedNotice(actor.getName())));
      }
      case FriendChange.Declined _ -> FriendText.info(actor, FriendsCopy.requestDenied(shown));
      case FriendChange.Withdrawn _ -> FriendText.info(actor, FriendsCopy.requestWithdrawn(shown));
      case FriendChange.Unfriended _ ->
          FriendText.info(actor, FriendsCopy.friendshipRemoved(shown));
    }
  }
}
