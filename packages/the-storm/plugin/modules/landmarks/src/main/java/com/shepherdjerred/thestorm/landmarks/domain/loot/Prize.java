package com.shepherdjerred.thestorm.landmarks.domain.loot;

import java.util.List;

/**
 * Something a table can give.
 *
 * @param key for a part its name, for a book its tier, for an ordinary item its Minecraft key
 */
public record Prize(Kind kind, String key) {

  public enum Kind {
    NOTHING,
    SHARD,
    /** A material of the skygear module, such as {@code skyglass} or {@code storm_core}. */
    PART,
    /** A spell book of one tier. */
    BOOK,
    /** An ordinary Minecraft item. */
    PLAIN
  }

  private static final List<String> PARTS =
      List.of("skyglass", "root_claw", "storm_core", "skyship_rope", "bottled_gust");

  private static final String BOOK = "book:";

  /** Reads {@code shard}, {@code skyglass}, {@code book:3}, {@code minecraft:bread} and so on. */
  public static Prize of(String text) {
    if (text.equals("nothing")) return new Prize(Kind.NOTHING, "");
    if (text.equals("shard")) return new Prize(Kind.SHARD, "");
    if (PARTS.contains(text)) return new Prize(Kind.PART, text);
    if (text.matches(BOOK + "[1-5]")) return new Prize(Kind.BOOK, text.substring(BOOK.length()));
    if (text.matches("minecraft:[a-z0-9_]+")) return new Prize(Kind.PLAIN, text);
    throw new IllegalArgumentException("not something a loot table can give: " + text);
  }

  /** The tier of a book. */
  public int tier() {
    return Integer.parseInt(key);
  }
}
