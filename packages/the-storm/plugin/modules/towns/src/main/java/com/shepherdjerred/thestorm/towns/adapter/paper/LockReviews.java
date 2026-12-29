package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Each command or screen consumes the same single-use, viewer-bound decision. */
final class LockReviews {
  private record Review(long nonce, UUID world, Instant until, Consumer<Player> commit) {}

  private final Map<UUID, Review> pending = new HashMap<>();
  private final ModuleContext context;
  private long next;

  LockReviews(ModuleContext context) {
    this.context = context;
  }

  static Screen.Action action(String key, Material icon, String text, Consumer<Player> submit) {
    return new Screen.Action(key, icon, Component.text(text), submit);
  }

  static Component button(String text, String command) {
    return Component.text(" [" + text + "]", NamedTextColor.AQUA)
        .clickEvent(ClickEvent.runCommand(command));
  }

  static void error(Player player, String text) {
    player.sendMessage(Notices.error(Notices.LOCKS, text));
  }

  void show(Player player, String title, String description, List<Screen.Action> actions) {
    show(
        player,
        title,
        new Screen.Content(Component.text(description), Optional.empty(), Optional.empty()),
        actions);
  }

  static Screen.Content protectedContent(String description, Optional<String> selected) {
    return new Screen.Content(
        Component.text(description),
        Optional.of(
            new Screen.Section(
                Component.text(TownsCopy.workshopLimits()),
                Component.text(TownsCopy.workshopBoundaries()))),
        selected);
  }

  void show(Player player, String title, Screen.Content content, List<Screen.Action> actions) {
    forget(player);
    context
        .services()
        .find(StormScreens.class)
        .ifPresentOrElse(
            screens ->
                screens.open(
                    player, new Screen(Component.text(title), content, actions, Optional.empty())),
            () -> player.sendMessage(content.combined()));
  }

  void ask(Player player, String message, Consumer<Player> commit, List<Screen.Action> extra) {
    var review =
        new Review(
            ++next, player.getWorld().getUID(), context.time().instant().plusSeconds(120), commit);
    pending.put(player.getUniqueId(), review);
    var key = Long.toString(review.nonce());
    var actions = new ArrayList<Screen.Action>();
    actions.add(
        action(
            "apply",
            Material.LIME_DYE,
            TownsCopy.workshopApply(),
            target -> respond(target, key, true)));
    actions.addAll(extra);
    actions.add(
        action(
            "cancel",
            Material.BARRIER,
            TownsCopy.workshopCancel(),
            target -> respond(target, key, false)));
    var content = protectedContent(message, Optional.empty());
    player.sendMessage(
        Notices.info(Notices.LOCKS, message)
            .appendNewline()
            .append(Component.text(TownsCopy.workshopBoundaries()))
            .append(button(TownsCopy.workshopApply(), "/lock apply " + key))
            .append(button(TownsCopy.workshopCancel(), "/lock cancel " + key)));
    context
        .services()
        .find(StormScreens.class)
        .ifPresent(screens ->
            screens.open(
                player,
                new Screen(
                    Component.text(TownsCopy.workshopReview()),
                    content,
                    actions,
                    Optional.empty())));
  }

  void respond(Player player, String key, boolean apply) {
    var review = pending.get(player.getUniqueId());
    if (review == null || !Long.toString(review.nonce()).equals(key)) {
      error(player, TownsCopy.workshopStale());
      return;
    }
    forget(player);
    if (!review.world().equals(player.getWorld().getUID())
        || !context.time().instant().isBefore(review.until())) {
      error(player, TownsCopy.workshopStale());
    } else if (apply) {
      review.commit().accept(player);
    } else {
      player.sendMessage(Notices.info(Notices.LOCKS, TownsCopy.workshopCancelled()));
    }
  }

  void forget(Player player) {
    pending.remove(player.getUniqueId());
  }
}
