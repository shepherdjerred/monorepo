package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.util.ArrayList;
import java.util.List;
import java.util.function.ObjIntConsumer;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** The same slice, position and navigation on every client. */
record ScreenPage(
    Component title, Screen.Content content, List<Action> items, List<Action> navigation) {
  Component body() {
    return content.combined();
  }

  Component label(Action action) {
    return selected(action) ? Component.text("✓ ").append(action.label()) : action.label();
  }

  boolean selected(Action action) {
    return content.selected().filter(action.id()::equals).isPresent();
  }

  private static final int PER_PAGE = 7;

  static ScreenPage at(Screen screen, int index, ObjIntConsumer<Player> turn) {
    var start = index * PER_PAGE;
    var end = Math.min(screen.actions().size(), start + PER_PAGE);
    var items = screen.actions().subList(start, end);
    var controls = new ArrayList<Action>();
    screen.back().ifPresent(controls::add);
    if (index > 0) {
      controls.add(
          new Action(
              "previous",
              Material.ARROW,
              Component.text(SettingsCopy.stormPrevious()),
              player -> turn.accept(player, index - 1)));
    }
    if (end < screen.actions().size()) {
      controls.add(
          new Action(
              "next",
              Material.ARROW,
              Component.text(SettingsCopy.stormNext()),
              player -> turn.accept(player, index + 1)));
    }
    controls.add(
        new Action(
            "close", Material.BARRIER, Component.text(SettingsCopy.stormClose()), player -> {}));
    return new ScreenPage(screen.title(), screen.content(), items, List.copyOf(controls));
  }

  Stream<Action> actions() {
    return Stream.concat(items.stream(), navigation.stream());
  }

  ScreenPage withPackOffer(java.util.function.Consumer<Player> accept) {
    var controls = new ArrayList<>(navigation);
    controls.add(
        controls.size() - 1,
        new Action(
            "request-pack", Material.PAINTING, Component.text(SettingsCopy.stormOffer()), accept));
    return new ScreenPage(title, content, items, List.copyOf(controls));
  }
}
