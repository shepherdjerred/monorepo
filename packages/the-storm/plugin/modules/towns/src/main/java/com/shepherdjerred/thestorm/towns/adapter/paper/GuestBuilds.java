package com.shepherdjerred.thestorm.towns.adapter.paper;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Which blocks a guest builder placed, so a guest may take those back and nothing else of the
 * town's. Marks live in the chunk, one entry per block as {@code x,y,z,MATERIAL,uuid}, and are
 * valid only while the block is still the material the guest placed. Any removal that is not the
 * guest breaking it (explosions, fire, pistons, decay) forgets the mark, so a later block at the
 * same spot never inherits a guest's right to break it.
 */
final class GuestBuilds {

  /** Deny a placement upfront if any affected chunk would exceed this many marks. */
  static final int MAX_PER_CHUNK = 512;

  private final NamespacedKey key;

  GuestBuilds(NamespacedKey key) {
    this.key = key;
  }

  boolean canRecord(Collection<Block> blocks) {
    var byChunk = blocks.stream().collect(java.util.stream.Collectors.groupingBy(Block::getChunk));
    for (var group : byChunk.values()) {
      var current = marks(group.getFirst());
      int needed = 0;
      for (var block : group) {
        if (current.at(block, false) == null) needed++;
      }
      if (current.size() + needed > MAX_PER_CHUNK) return false;
    }
    return true;
  }

  /** Remembers that {@code guest} placed {@code block}; false when the chunk is at its cap. */
  boolean record(Block block, UUID guest) {
    var marks = marks(block).without(block);
    if (marks.size() >= MAX_PER_CHUNK) {
      return false;
    }
    store(block, marks.with(block, guest));
    return true;
  }

  /** The guest who placed this exact block, or null when nobody did or it has changed since. */
  @Nullable UUID placedBy(Block block) {
    return marks(block).at(block);
  }

  void forget(Block block) {
    var marks = marks(block);
    if (marks.at(block, false) != null) {
      store(block, marks.without(block));
    }
  }

  void forgetAll(Collection<Block> blocks) {
    blocks.forEach(this::forget);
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

  private record Marks(List<Mark> marks) {

    static final Marks NONE = new Marks(List.of());

    static Marks parse(String stored) {
      var parsed = new ArrayList<Mark>();
      for (var part : stored.split(";", -1)) {
        if (!part.isEmpty()) {
          parsed.add(Mark.parse(part));
        }
      }
      return new Marks(List.copyOf(parsed));
    }

    int size() {
      return marks.size();
    }

    boolean isEmpty() {
      return marks.isEmpty();
    }

    @Nullable UUID at(Block block) {
      return at(block, true);
    }

    @Nullable UUID at(Block block, boolean mustMatchMaterial) {
      for (var mark : marks) {
        if (mark.covers(block) && (!mustMatchMaterial || mark.material() == block.getType())) {
          return mark.guest();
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

    Marks with(Block block, UUID guest) {
      var kept = new ArrayList<>(marks);
      kept.add(
          new Mark(new Spot(block.getX(), block.getY(), block.getZ()), block.getType(), guest));
      return new Marks(List.copyOf(kept));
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

  private record Spot(int x, int y, int z) {}

  private record Mark(Spot spot, Material material, UUID guest) {

    static Mark parse(String part) {
      var fields = part.split(",", -1);
      if (fields.length != 5) {
        throw new IllegalArgumentException("Unreadable guest mark " + part);
      }
      return new Mark(
          new Spot(
              Integer.parseInt(fields[0]),
              Integer.parseInt(fields[1]),
              Integer.parseInt(fields[2])),
          Material.valueOf(fields[3]),
          UUID.fromString(fields[4]));
    }

    boolean covers(Block block) {
      return spot.equals(new Spot(block.getX(), block.getY(), block.getZ()));
    }

    String encode() {
      return spot.x() + "," + spot.y() + "," + spot.z() + "," + material.name() + "," + guest;
    }
  }
}
