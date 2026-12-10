package com.shepherdjerred.thestorm.essentials.domain.kit;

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
    lines.add(
        starter.once()
            ? "Starter kit: every new player receives it once, on their first join."
            : "Starter kit: every new player receives it on their first join.");
    lines.add("It holds " + contents(starter) + ".");
    if (!starter.books().isEmpty()) {
      lines.add("Reopen the welcome book any time with /guide.");
    }
    lines.add(
        "There are no other kits to claim. Minigames hand out their own: /arena kit <class> in Mob"
            + " Arena and /rwf kit <kit> in Search and Destroy (/rwf kits shows them).");
    return List.copyOf(lines);
  }

  /**
   * {@code kit}'s items then books, as a sentence fragment such as {@code iron sword, 16 cooked
   * porkchop and the book "Welcome"}.
   */
  static String contents(Kit kit) {
    var parts = new ArrayList<String>();
    kit.items().forEach(item -> parts.add(describe(item)));
    kit.books().forEach(book -> parts.add("the book \"" + book.title() + "\""));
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
