package com.shepherdjerred.thestorm.towns.adapter.paper;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.TileState;
import org.bukkit.entity.Entity;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Who placed a lockable block, so only they may lock it and nobody can lock someone else's unlocked
 * block out from under them. A container keeps the placer on itself. A door, trapdoor or fence gate
 * has no tile data, so the chunk keeps those. A hopper or chest minecart (or chest boat) keeps the
 * player who put it down, so it can carry items between that player's locks. Blocks placed before
 * locks existed, generated ones, and carts a dispenser put down have no placer.
 */
final class Placers {

  private final NamespacedKey key;

  Placers(NamespacedKey key) {
    this.key = key;
  }

  boolean record(Block block, UUID player) {
    if (block.getState(false) instanceof TileState tile) {
      tile.getPersistentDataContainer().set(key, PersistentDataType.STRING, player.toString());
      return tile.update();
    }
    store(block, marks(block).without(block).with(block, player));
    return true;
  }

  @Nullable UUID placedBy(Block block) {
    if (block.getState(false) instanceof TileState tile) {
      var stored = tile.getPersistentDataContainer().get(key, PersistentDataType.STRING);
      return stored == null ? null : UUID.fromString(stored);
    }
    return marks(block).at(block);
  }

  /** Remembers that {@code player} put {@code entity} (a cart or boat with an inventory) down. */
  void record(Entity entity, UUID player) {
    entity.getPersistentDataContainer().set(key, PersistentDataType.STRING, player.toString());
  }

  /** Who put {@code entity} down by hand, or null when nobody did. */
  @Nullable UUID placedBy(Entity entity) {
    var stored = entity.getPersistentDataContainer().get(key, PersistentDataType.STRING);
    return stored == null ? null : UUID.fromString(stored);
  }

  /** Drops a door, trapdoor or gate's placer when the block is gone. */
  void forget(Block block) {
    var marks = marks(block);
    if (marks.at(block) != null) {
      store(block, marks.without(block));
    }
  }

  private Marks marks(Block block) {
    var stored = block.getChunk().getPersistentDataContainer().get(key, PersistentDataType.STRING);
    return stored == null ? Marks.NONE : Marks.parse(stored);
  }

  private void store(Block block, Marks marks) {
    var container = block.getChunk().getPersistentDataContainer();
    if (marks.isEmpty()) {
      container.remove(key);
    } else {
      container.set(key, PersistentDataType.STRING, marks.encode());
    }
  }

  /** Placers of the non-tile blocks in one chunk, kept as {@code x,y,z,uuid} entries. */
  private record Marks(List<Mark> marks) {

    static final Marks NONE = new Marks(List.of());

    static Marks parse(String stored) {
      var marks = new ArrayList<Mark>();
      var start = 0;
      for (var i = 0; i <= stored.length(); i++) {
        if (i == stored.length() || stored.charAt(i) == ';') {
          if (i > start) {
            marks.add(Mark.parse(stored.substring(start, i)));
          }
          start = i + 1;
        }
      }
      return new Marks(List.copyOf(marks));
    }

    @Nullable UUID at(Block block) {
      for (var mark : marks) {
        if (mark.covers(block)) {
          return mark.player();
        }
      }
      return null;
    }

    Marks without(Block block) {
      var kept = new ArrayList<Mark>();
      for (var mark : marks) {
        if (!mark.covers(block)) {
          kept.add(mark);
        }
      }
      return new Marks(List.copyOf(kept));
    }

    Marks with(Block block, UUID player) {
      var kept = new ArrayList<>(without(block).marks);
      kept.add(new Mark(block.getX(), block.getY(), block.getZ(), player));
      return new Marks(List.copyOf(kept));
    }

    boolean isEmpty() {
      return marks.isEmpty();
    }

    String encode() {
      var encoded = new StringBuilder();
      for (var mark : marks) {
        if (!encoded.isEmpty()) {
          encoded.append(';');
        }
        encoded.append(mark.encode());
      }
      return encoded.toString();
    }
  }

  private record Mark(int x, int y, int z, UUID player) {

    static Mark parse(String part) {
      var first = part.indexOf(',');
      var second = part.indexOf(',', first + 1);
      var third = part.indexOf(',', second + 1);
      if (first < 1 || second < 0 || third < 0 || part.indexOf(',', third + 1) >= 0) {
        throw new IllegalArgumentException("Unreadable placer mark " + part);
      }
      return new Mark(
          Integer.parseInt(part.substring(0, first)),
          Integer.parseInt(part.substring(first + 1, second)),
          Integer.parseInt(part.substring(second + 1, third)),
          UUID.fromString(part.substring(third + 1)));
    }

    boolean covers(Block block) {
      return block.getX() == x && block.getY() == y && block.getZ() == z;
    }

    String encode() {
      return x + "," + y + "," + z + "," + player;
    }
  }
}
