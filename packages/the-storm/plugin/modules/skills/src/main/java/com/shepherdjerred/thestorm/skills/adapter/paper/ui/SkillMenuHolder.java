package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.skills.domain.MilestoneCatalog.MilestoneReward;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.util.Map;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.jspecify.annotations.Nullable;

/** InventoryHolder marker hierarchy for every Skills Chest GUI. */
public sealed interface SkillMenuHolder extends InventoryHolder
    permits SkillMenuHolder.Detail,
        SkillMenuHolder.Gifts,
        SkillMenuHolder.Leaderboard,
        SkillMenuHolder.Overview,
        SkillMenuHolder.Preferences {

  /** Active tab inside the Leaderboard menu. */
  enum LeaderboardMode {
    OVERALL,
    SKILL,
    TOWNS
  }

  final class Overview implements SkillMenuHolder {
    private final Map<Integer, Skill> skillSlots;
    private @Nullable Inventory inventory;

    public Overview(Map<Integer, Skill> skillSlots) {
      this.skillSlots = Map.copyOf(skillSlots);
    }

    public Map<Integer, Skill> skillSlots() {
      return skillSlots;
    }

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
  }

  final class Detail implements SkillMenuHolder {
    private final Skill skill;
    private final Map<Integer, String> abilitySlots;
    private final Map<Integer, String> spec1Slots;
    private final Map<Integer, String> spec2Slots;
    private @Nullable Inventory inventory;

    public Detail(
        Skill skill,
        Map<Integer, String> abilitySlots,
        Map<Integer, String> spec1Slots,
        Map<Integer, String> spec2Slots) {
      this.skill = skill;
      this.abilitySlots = Map.copyOf(abilitySlots);
      this.spec1Slots = Map.copyOf(spec1Slots);
      this.spec2Slots = Map.copyOf(spec2Slots);
    }

    public Skill skill() {
      return skill;
    }

    public Map<Integer, String> abilitySlots() {
      return abilitySlots;
    }

    public Map<Integer, String> spec1Slots() {
      return spec1Slots;
    }

    public Map<Integer, String> spec2Slots() {
      return spec2Slots;
    }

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
  }

  final class Leaderboard implements SkillMenuHolder {
    private final LeaderboardMode mode;
    private final @Nullable Skill skill;
    private final Map<Integer, Skill> skillSelectorSlots;
    private @Nullable Inventory inventory;

    public Leaderboard(
        LeaderboardMode mode, @Nullable Skill skill, Map<Integer, Skill> skillSelectorSlots) {
      this.mode = mode;
      this.skill = skill;
      this.skillSelectorSlots = Map.copyOf(skillSelectorSlots);
    }

    public LeaderboardMode mode() {
      return mode;
    }

    public @Nullable Skill skill() {
      return skill;
    }

    public Map<Integer, Skill> skillSelectorSlots() {
      return skillSelectorSlots;
    }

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
  }

  final class Gifts implements SkillMenuHolder {
    private final Map<Integer, MilestoneReward> giftSlots;
    private @Nullable Inventory inventory;

    public Gifts(Map<Integer, MilestoneReward> giftSlots) {
      this.giftSlots = Map.copyOf(giftSlots);
    }

    public Map<Integer, MilestoneReward> giftSlots() {
      return giftSlots;
    }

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
  }

  final class Preferences implements SkillMenuHolder {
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
  }
}
