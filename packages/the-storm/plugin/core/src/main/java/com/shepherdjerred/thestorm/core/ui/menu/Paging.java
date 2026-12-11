package com.shepherdjerred.thestorm.core.ui.menu;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.Component;

/**
 * A list of buttons spread over as many pages as it needs. Every page keeps its last row for
 * navigation: back in the first column, previous and next around a page counter in the middle, and
 * any {@code footer} buttons in the other columns.
 *
 * @param title every page's title
 * @param rows rows per page, 2 to 6, including the navigation row
 * @param entries the buttons to list, in order
 * @param back what the back button does; no back button when empty
 * @param footer extra navigation-row buttons by column (1, 2, 6, 7 or 8)
 */
public record Paging(
    Component title,
    int rows,
    List<MenuButton> entries,
    Optional<MenuAction> back,
    Map<Integer, MenuButton> footer) {

  static final int BACK_COLUMN = 0;
  static final int PREVIOUS_COLUMN = 3;
  static final int COUNTER_COLUMN = 4;
  static final int NEXT_COLUMN = 5;

  public Paging {
    if (rows < 2 || rows > MenuPage.MAX_ROWS) {
      throw new IllegalArgumentException("a paged menu has 2 to 6 rows, not " + rows);
    }
    entries = List.copyOf(entries);
    footer = Map.copyOf(footer);
    for (var column : footer.keySet()) {
      if (column < 0
          || column >= MenuPage.WIDTH
          || List.of(BACK_COLUMN, PREVIOUS_COLUMN, COUNTER_COLUMN, NEXT_COLUMN).contains(column)) {
        throw new IllegalArgumentException("footer column " + column + " is taken or outside");
      }
    }
  }

  /** Entries shown on one page. */
  public int perPage() {
    return (rows - 1) * MenuPage.WIDTH;
  }

  /** How many pages the entries fill; an empty list still has one page. */
  public int pages() {
    return Math.max(1, Math.ceilDiv(entries.size(), perPage()));
  }

  /** {@code page} held within the pages that exist, for redrawing after the list shrank. */
  public int clamp(int page) {
    return Math.clamp(page, 0, pages() - 1);
  }
}
