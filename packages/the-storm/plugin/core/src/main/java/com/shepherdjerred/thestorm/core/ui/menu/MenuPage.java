package com.shepherdjerred.thestorm.core.ui.menu;

import java.util.HashMap;
import java.util.Map;
import net.kyori.adventure.text.Component;

/**
 * One screen of a chest menu: a title, a whole number of rows and the buttons by slot.
 *
 * @param title the inventory title
 * @param rows 1 to 6 rows of nine slots
 * @param buttons the buttons, by slot
 */
public record MenuPage(Component title, int rows, Map<Integer, MenuButton> buttons) {

  public static final int WIDTH = 9;
  public static final int MAX_ROWS = 6;

  public MenuPage {
    if (rows < 1 || rows > MAX_ROWS) {
      throw new IllegalArgumentException("a chest menu has 1 to 6 rows, not " + rows);
    }
    buttons = Map.copyOf(buttons);
    for (var slot : buttons.keySet()) {
      if (slot < 0 || slot >= rows * WIDTH) {
        throw new IllegalArgumentException("slot " + slot + " is outside a " + rows + "-row menu");
      }
    }
  }

  /** The number of slots. */
  public int size() {
    return rows * WIDTH;
  }

  /** A builder for a page of {@code rows} rows. */
  public static Builder builder(Component title, int rows) {
    return new Builder(title, rows);
  }

  /** Collects buttons for a page. */
  public static final class Builder {
    private final Component title;
    private final int rows;
    private final Map<Integer, MenuButton> buttons = new HashMap<>();

    private Builder(Component title, int rows) {
      this.title = title;
      this.rows = rows;
    }

    /** Puts {@code button} in {@code slot}, replacing what was there. */
    public Builder set(int slot, MenuButton button) {
      buttons.put(slot, button);
      return this;
    }

    public MenuPage build() {
      return new MenuPage(title, rows, buttons);
    }
  }
}
