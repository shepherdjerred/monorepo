package com.shepherdjerred.thestorm.essentials.domain.kit;

import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;

/**
 * What {@code /kit} says: the first-join starter kit and where minigame kits come from. It only
 * explains; kits are delivered automatically and nothing here hands out items.
 */
public final class KitGuide {

  private KitGuide() {}

  /** The lines that describe {@code starter}, the kit every new player receives. */
  public static List<String> lines(Kit starter) {
    var lines = new ArrayList<String>();
    lines.add(starter.once() ? EssentialsCopy.kitGuideOnce() : EssentialsCopy.kitGuideRepeat());
    lines.add(EssentialsCopy.kitGuideHolds(contents(starter)));
    if (!starter.books().isEmpty()) {
      lines.add(EssentialsCopy.kitGuideReopen());
    }
    lines.add(EssentialsCopy.kitGuideMinigames());
    return List.copyOf(lines);
  }

  /**
   * {@code kit}'s items then books, as a sentence fragment such as {@code iron sword, 16 cooked
   * porkchop and the book "Welcome"}.
   */
  static String contents(Kit kit) {
    var parts = new ArrayList<String>();
    kit.items().forEach(item -> parts.add(describe(item)));
    kit.books().forEach(book -> parts.add(EssentialsCopy.kitGuideBook(book.title())));
    if (parts.size() == 1) {
      return parts.getFirst();
    }
    return String.join(", ", parts.subList(0, parts.size() - 1)) + " and " + parts.getLast();
  }

  private static String describe(KitItem item) {
    var name = item.material().toLowerCase(Locale.ROOT).replace('_', ' ');
    var described = item.amount() == 1 ? name : item.amount() + " " + name;
    if (item.enchantments().isEmpty()) {
      return described;
    }
    return described
        + " ("
        + item.enchantments().entrySet().stream()
            .map(entry -> entry.getKey().replace('_', ' ') + " " + entry.getValue())
            .collect(Collectors.joining(", "))
        + ")";
  }
}
