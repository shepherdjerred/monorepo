package com.shepherdjerred.thestorm.core.ui;

import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * A page in a player's flow. The owning module supplies the same actions for all renderers. A
 * screen describes a specific selection, never a future lookup of what the player is facing.
 */
public record Screen(
    Component title, Content content, List<Action> actions, Optional<Action> back) {
  public record Section(Component title, Component body) {}

  /** Rich clients can lay these out separately. Text, dialogs and lore keep both sections. */
  public record Content(Component main, Optional<Section> note, Optional<String> selected) {
    public Component combined() {
      return note.map(section ->
              main.appendNewline()
                  .appendNewline()
                  .append(section.title())
                  .appendNewline()
                  .append(section.body()))
          .orElse(main);
    }
  }

  public Component body() {
    return content.combined();
  }

  public Screen(Component title, Component body, List<Action> actions, Optional<Action> back) {
    this(title, new Content(body, Optional.empty(), Optional.empty()), actions, back);
  }

  public Screen {
    actions = List.copyOf(actions);
    var ids = new HashSet<String>();
    Stream.concat(actions.stream(), back.stream())
        .forEach(action -> {
          if (!ids.add(action.id())) {
            throw new IllegalArgumentException("Duplicate screen action: " + action.id());
          }
        });
  }

  public Screen(Component title, Component body, List<Action> actions) {
    this(title, body, actions, Optional.empty());
  }

  /** A stable action id within this screen, an inventory icon and one player-bound callback. */
  public record Action(String id, Material icon, Component label, Consumer<Player> onSelect) {
    public Action {
      if (id.isBlank() || !icon.isItem() || icon.isAir()) {
        throw new IllegalArgumentException("Invalid screen action: " + id + " / " + icon);
      }
    }
  }
}
