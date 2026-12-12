package com.shepherdjerred.thestorm.core.hud;

import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.entity.Player;
import org.bukkit.scoreboard.Scoreboard;
import org.jspecify.annotations.Nullable;

/**
 * Owns assignments to the whole player scoreboard, preserving each board's teams. Main thread only.
 */
public final class SidebarSlots {
  /** From the lowest-priority quest sidebar to the highest-priority match scoreboard. */
  public enum Owner {
    QUEST,
    ARENA,
    RWF
  }

  private static final class Slot {
    private Player player;
    private final Map<Owner, Scoreboard> boards = new EnumMap<>(Owner.class);
    private Scoreboard previous;
    private @Nullable Scoreboard applied;

    private Slot(Player player) {
      this.player = player;
      previous = player.getScoreboard();
    }
  }

  private final Predicate<UUID> questVisible;
  private final Map<UUID, Slot> slots = new HashMap<>();

  public SidebarSlots(Predicate<UUID> questVisible) {
    this.questVisible = questVisible;
  }

  /** Offers the module's scoreboard until that module withdraws it. */
  public void show(Player player, Owner owner, Scoreboard board) {
    var slot = slots.computeIfAbsent(player.getUniqueId(), ignored -> new Slot(player));
    slot.player = player;
    slot.boards.put(owner, board);
    apply(slot);
  }

  /** Withdraws this board only. A newer board from the same owner may already have replaced it. */
  public void hide(Player player, Owner owner, Scoreboard board) {
    var id = player.getUniqueId();
    var slot = slots.get(id);
    if (slot != null && slot.boards.remove(owner, board)) {
      slot.player = player;
      apply(slot);
      if (slot.boards.isEmpty()) slots.remove(id);
    }
  }

  void refresh(UUID player) {
    var slot = slots.get(player);
    if (slot != null) apply(slot);
  }

  void forget(UUID player) {
    var slot = slots.remove(player);
    if (slot != null) restore(slot);
  }

  void close() {
    slots.values().forEach(SidebarSlots::restore);
    slots.clear();
  }

  private void apply(Slot slot) {
    var current = slot.player.getScoreboard();
    if (!current.equals(slot.applied)) slot.previous = current;
    var next = slot.boards.get(Owner.RWF);
    if (next == null) next = slot.boards.get(Owner.ARENA);
    if (next == null && questVisible.test(slot.player.getUniqueId()))
      next = slot.boards.get(Owner.QUEST);
    if (next == null) {
      restore(slot);
    } else if (!current.equals(next)) {
      slot.player.setScoreboard(next);
    }
    slot.applied = next;
  }

  private static void restore(Slot slot) {
    if (slot.player.getScoreboard().equals(slot.applied)) {
      slot.player.setScoreboard(slot.previous);
    }
  }
}
