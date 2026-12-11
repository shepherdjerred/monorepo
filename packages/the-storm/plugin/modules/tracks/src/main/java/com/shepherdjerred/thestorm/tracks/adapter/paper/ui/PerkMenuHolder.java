package com.shepherdjerred.thestorm.tracks.adapter.paper.ui;

import com.shepherdjerred.thestorm.tracks.app.Quote;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.util.Map;
import java.util.Optional;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.jspecify.annotations.Nullable;

/**
 * Marks the inventories of the {@code /perks} menu and remembers what each slot means, so a click
 * is read from the holder rather than from the item under the cursor.
 */
public abstract sealed class PerkMenuHolder implements InventoryHolder
    permits PerkMenuHolder.Confirm, PerkMenuHolder.Overview, PerkMenuHolder.TrackView {

  private @Nullable Inventory inventory;

  void bind(Inventory inventory) {
    this.inventory = inventory;
  }

  @Override
  public Inventory getInventory() {
    if (inventory == null) {
      throw new IllegalStateException("inventory not bound");
    }
    return inventory;
  }

  /** Every track's icon and standing; a track icon opens that track. */
  public static final class Overview extends PerkMenuHolder {

    private final Map<Integer, Track> trackSlots;

    Overview(Map<Integer, Track> trackSlots) {
      this.trackSlots = Map.copyOf(trackSlots);
    }

    /** The track whose icon is in {@code slot}, if any. */
    public Optional<Track> trackAt(int slot) {
      return Optional.ofNullable(trackSlots.get(slot));
    }
  }

  /** One track's five levels and the button that buys the next one. */
  public static final class TrackView extends PerkMenuHolder {

    private final Track track;

    TrackView(Track track) {
      this.track = track;
    }

    public Track track() {
      return track;
    }
  }

  /** CONFIRM or CANCEL for one quoted level; the purchase starts at most once. */
  public static final class Confirm extends PerkMenuHolder {

    private final Quote quote;
    private boolean started;

    Confirm(Quote quote) {
      this.quote = quote;
    }

    public Quote quote() {
      return quote;
    }

    /** Marks the purchase started; false if it already was, so a double click buys once. */
    boolean start() {
      if (started) {
        return false;
      }
      started = true;
      return true;
    }
  }
}
