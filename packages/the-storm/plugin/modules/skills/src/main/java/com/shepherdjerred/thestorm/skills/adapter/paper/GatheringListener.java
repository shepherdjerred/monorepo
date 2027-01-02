package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import com.shepherdjerred.thestorm.skills.domain.ActiveAbility;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPerks;
import com.shepherdjerred.thestorm.skills.domain.TreasureTable;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.Ageable;
import org.bukkit.block.data.Bisected;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockDamageEvent;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerHarvestBlockEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Handles Mining, Woodcutting, Excavation, Herbalism, and Fishing progression and perks. */
final class GatheringListener implements Listener {

  static final int VEIN_PULSE_LIMIT = 24;
  static final int TREE_FELLER_LIMIT = 64;
  static final int MAX_STALK_SCAN = 16;

  private static final BlockFace[] CARDINAL_FACES = {
    BlockFace.UP, BlockFace.DOWN, BlockFace.NORTH, BlockFace.SOUTH, BlockFace.EAST, BlockFace.WEST
  };

  private record BreakSnapshot(Player player, Skill skill, Block block, Material material) {}

  private record DropTarget(Player player, Skill skill, Location location, List<ItemStack> drops) {}

  private final SkillRuntime runtime;
  private final AbilityManager abilities;
  private final Set<BlockPosition> breakingInProgress = new HashSet<>();

  GatheringListener(SkillRuntime runtime, AbilityManager abilities) {
    this.runtime = runtime;
    this.abilities = abilities;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBreak(BlockBreakEvent event) {
    var block = event.getBlock();
    var pos = SkillRuntime.position(block);
    if (breakingInProgress.contains(pos)) {
      return;
    }
    var player = event.getPlayer();
    var material = block.getType();
    boolean eligible = runtime.survival(player) && event.isDropItems();
    var tool = player.getInventory().getItemInMainHand();
    var skill = SkillActivities.block(block);
    List<ItemStack> drops =
        skill.isPresent() && eligible ? VerticalStalks.snapshotDrops(block, tool) : List.of();
    var upperStalk = VerticalStalks.captureAbove(block, tool, eligible, MAX_STALK_SCAN);
    if (!upperStalk.isEmpty()) {
      handleStalkBreak(
          new BreakSnapshot(player, Skill.HERBALISM, block, material), drops, upperStalk, eligible);
      return;
    }
    boolean ignorePlaced = SkillActivities.isCrop(material);
    var _ =
        checkPlaced(block, material)
            .whenCompleteAsync(
                (placed, failure) -> {
                  if (failure != null) {
                    runtime.context().logger().error("Could not check skill block", failure);
                  } else if ((ignorePlaced || !placed) && eligible && !drops.isEmpty()) {
                    skill.ifPresent(awarded ->
                        handleNaturalBreak(
                            new BreakSnapshot(player, awarded, block, material), drops));
                  }
                },
                runtime.context().scheduler().mainThread());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onHarvest(PlayerHarvestBlockEvent event) {
    var player = event.getPlayer();
    var block = event.getHarvestedBlock();
    var material = block.getType();
    if (!runtime.survival(player) || !SkillActivities.isHarvestableBerryBlock(material)) {
      return;
    }
    var harvested = event.getItemsHarvested().stream().map(ItemStack::clone).toList();
    if (harvested.isEmpty()) {
      return;
    }
    abilities.triggerIfArmed(player, Skill.HERBALISM);
    var active = abilities.activeAbility(player.getUniqueId(), Skill.HERBALISM).orElse(null);
    int xp = SkillActivities.blockExperience(Skill.HERBALISM, material, runtime.config());
    var location = block.getLocation();
    runtime.award(
        player,
        Skill.HERBALISM,
        xp,
        SkillRuntime.XpContext.at(Skill.HERBALISM, location, "block_harvest"));
    dropExtraIfTriggered(new DropTarget(player, Skill.HERBALISM, location, harvested), active);
  }

  private void handleStalkBreak(
      BreakSnapshot snap,
      List<ItemStack> drops,
      List<VerticalStalks.Segment> upperStalk,
      boolean eligible) {
    var originPos = SkillRuntime.position(snap.block());
    var positions = new ArrayList<BlockPosition>(upperStalk.size() + 1);
    positions.add(originPos);
    for (var segment : upperStalk) {
      positions.add(segment.position());
    }
    var _ =
        runtime
            .levels()
            .wasPlacedAndForgetAll(positions)
            .whenCompleteAsync(
                (placedSet, failure) -> {
                  if (failure != null) {
                    runtime.context().logger().error("Could not check stalk skill blocks", failure);
                    return;
                  }
                  if (!eligible || placedSet == null) {
                    return;
                  }
                  if (!placedSet.contains(originPos) && !drops.isEmpty()) {
                    handleNaturalBreak(snap, drops);
                  }
                  awardUpperStalk(snap.player(), upperStalk, placedSet);
                },
                runtime.context().scheduler().mainThread());
  }

  private void awardUpperStalk(
      Player player, List<VerticalStalks.Segment> upperStalk, Set<BlockPosition> placedSet) {
    for (var segment : upperStalk) {
      if (!placedSet.contains(segment.position()) && !segment.drops().isEmpty()) {
        handleNaturalStalkSegment(player, segment);
      }
    }
  }

  private void handleNaturalStalkSegment(Player player, VerticalStalks.Segment segment) {
    abilities.triggerIfArmed(player, Skill.HERBALISM);
    var active = abilities.activeAbility(player.getUniqueId(), Skill.HERBALISM).orElse(null);
    int xp = SkillActivities.blockExperience(Skill.HERBALISM, segment.material(), runtime.config());
    runtime.award(
        player,
        Skill.HERBALISM,
        xp,
        SkillRuntime.XpContext.at(Skill.HERBALISM, segment.location(), "stalk_break"));
    dropExtraIfTriggered(
        new DropTarget(player, Skill.HERBALISM, segment.location(), segment.drops()), active);
  }

  private java.util.concurrent.CompletableFuture<Boolean> checkPlaced(
      Block block, Material material) {
    var wasPlaced = runtime.levels().wasPlacedAndForget(SkillRuntime.position(block));
    if (Tag.FLOWERS.isTagged(material) && block.getBlockData() instanceof Bisected bisected) {
      var other =
          block.getRelative(
              bisected.getHalf() == Bisected.Half.TOP ? BlockFace.DOWN : BlockFace.UP);
      if (other.getType() == material) {
        return wasPlaced.thenCombine(
            runtime.levels().wasPlacedAndForget(SkillRuntime.position(other)),
            (first, second) -> first || second);
      }
    }
    return wasPlaced;
  }

  private void handleNaturalBreak(BreakSnapshot snap, List<ItemStack> drops) {
    var player = snap.player();
    var skill = snap.skill();
    var location = snap.block().getLocation();
    abilities.triggerIfArmed(player, skill);
    var active = abilities.activeAbility(player.getUniqueId(), skill).orElse(null);
    int xp = SkillActivities.blockExperience(skill, snap.material(), runtime.config());
    runtime.award(player, skill, xp, SkillRuntime.XpContext.at(skill, location, "block_break"));
    dropExtraIfTriggered(new DropTarget(player, skill, location, drops), active);
    applyGatheringSpecials(snap, drops, active);
  }

  private void applyGatheringSpecials(
      BreakSnapshot snap, List<ItemStack> drops, @Nullable ActiveAbility active) {
    switch (snap.skill()) {
      case MINING -> applyMining(snap, drops, active);
      case WOODCUTTING -> applyWoodcutting(snap, active);
      case EXCAVATION -> applyExcavation(snap, active);
      case HERBALISM -> applyHerbalism(snap);
      default -> {}
    }
  }

  private void applyMining(
      BreakSnapshot snap, List<ItemStack> drops, @Nullable ActiveAbility active) {
    var player = snap.player();
    var id = player.getUniqueId();
    int level = runtime.perkLevel(id, Skill.MINING);
    if (runtime.isPerkActive(id, Skill.MINING, "mining_spec2_autosmelt")
        && runtime.context().random().nextDouble() < SkillPerks.autoSmeltChance(level)) {
      dropAutoSmelted(snap.block().getLocation(), drops);
    }
    if (active != null && "vein_pulse".equals(active.id())) {
      var targetMaterial = snap.material();
      breakConnectedNatural(
          snap,
          VEIN_PULSE_LIMIT,
          candidate ->
              candidate.getType() == targetMaterial && SkillActivities.isOre(targetMaterial));
    }
  }

  private void dropAutoSmelted(Location location, List<ItemStack> drops) {
    for (var drop : drops) {
      if (CustomItems.isCustom(drop)) {
        continue;
      }
      SkillActivities.autoSmeltOutput(drop.getType())
          .ifPresent(ingot ->
              location
                  .getWorld()
                  .dropItemNaturally(location, new ItemStack(ingot, drop.getAmount())));
    }
  }

  private void applyWoodcutting(BreakSnapshot snap, @Nullable ActiveAbility active) {
    var player = snap.player();
    var id = player.getUniqueId();
    int level = runtime.perkLevel(id, Skill.WOODCUTTING);
    if (runtime.isPerkActive(id, Skill.WOODCUTTING, "woodcutting_forest_steward")
        && runtime.context().random().nextDouble() < 0.25 + level / 2000.0) {
      SkillActivities.saplingForLog(snap.material())
          .ifPresent(sapling ->
              snap.block()
                  .getWorld()
                  .dropItemNaturally(snap.block().getLocation(), new ItemStack(sapling, 1)));
    }
    if (active != null && "tree_feller".equals(active.id())) {
      breakConnectedNatural(
          snap, TREE_FELLER_LIMIT, candidate -> Tag.LOGS.isTagged(candidate.getType()));
    }
  }

  private void applyExcavation(BreakSnapshot snap, @Nullable ActiveAbility active) {
    var player = snap.player();
    int level = runtime.perkLevel(player.getUniqueId(), Skill.EXCAVATION);
    boolean boosted =
        active != null
            && ("giga_drill".equals(active.id())
                || "earth_sieve".equals(active.id())
                || "archaeology_surge".equals(active.id()));
    TreasureTable.rollExcavation(level, boosted, runtime.context().random())
        .ifPresent(drop -> {
          var item = runtime.treasureMaterializer().materialize(drop, runtime.context().random());
          snap.block().getWorld().dropItemNaturally(snap.block().getLocation(), item);
        });
  }

  private void applyHerbalism(BreakSnapshot snap) {
    if (!SkillActivities.isCrop(snap.material())) {
      return;
    }
    var player = snap.player();
    var id = player.getUniqueId();
    if (!runtime.isPerkActive(id, Skill.HERBALISM, "herbalism_green_thumb")) {
      return;
    }
    int level = runtime.perkLevel(id, Skill.HERBALISM);
    double chance = Math.min(1.0, 0.20 + level / 1250.0);
    if (runtime.context().random().nextDouble() >= chance) {
      return;
    }
    int stage = runtime.isPerkActive(id, Skill.HERBALISM, "herbalism_spec1_agronomist") ? 1 : 0;
    var block = snap.block();
    var cropType = snap.material();
    runtime
        .context()
        .scheduler()
        .runOnMainThreadLater(Duration.ofMillis(50), () -> replantCrop(block, cropType, stage));
  }

  private static void replantCrop(Block block, Material cropType, int stage) {
    if (!block.getType().isAir()) {
      return;
    }
    block.setType(cropType, false);
    if (block.getBlockData() instanceof Ageable ageable) {
      ageable.setAge(Math.min(stage, ageable.getMaximumAge()));
      block.setBlockData(ageable, false);
    }
  }

  /**
   * Collects up to {@code limit} connected blocks matching {@code matcher} that pass {@link
   * SkillRuntime#canBreak}, checks provenance asynchronously without blocking, and breaks only
   * natural blocks on the main thread.
   */
  private void breakConnectedNatural(BreakSnapshot snap, int limit, Predicate<Block> matcher) {
    var candidates = collectConnected(snap.player(), snap.block(), limit, matcher);
    var tool = snap.player().getInventory().getItemInMainHand().clone();
    for (var candidate : candidates) {
      var expectedType = candidate.getType();
      var _ =
          runtime
              .levels()
              .wasPlacedAndForget(SkillRuntime.position(candidate))
              .whenCompleteAsync(
                  (placed, failure) -> {
                    if (failure == null
                        && !placed
                        && candidate.getType() == expectedType
                        && snap.player().isOnline()
                        && runtime.canBreak(snap.player(), candidate)) {
                      breakExtraBlock(snap.player(), snap.skill(), candidate, tool);
                    }
                  },
                  runtime.context().scheduler().mainThread());
    }
  }

  private List<Block> collectConnected(
      Player player, Block origin, int limit, Predicate<Block> matcher) {
    var result = new ArrayList<Block>();
    var visited = new HashSet<BlockPosition>();
    var queue = new ArrayDeque<Block>();
    visited.add(SkillRuntime.position(origin));
    queue.add(origin);
    while (!queue.isEmpty() && result.size() < limit) {
      var current = queue.poll();
      for (var face : CARDINAL_FACES) {
        if (result.size() >= limit) {
          break;
        }
        var next = current.getRelative(face);
        var pos = SkillRuntime.position(next);
        if (visited.add(pos) && matcher.test(next) && runtime.canBreak(player, next)) {
          result.add(next);
          queue.add(next);
        }
      }
    }
    return result;
  }

  private void breakExtraBlock(Player player, Skill skill, Block block, ItemStack tool) {
    var pos = SkillRuntime.position(block);
    var material = block.getType();
    breakingInProgress.add(pos);
    try {
      if (block.breakNaturally(tool)) {
        int xp = SkillActivities.blockExperience(skill, material, runtime.config());
        runtime.award(
            player, skill, xp, SkillRuntime.XpContext.at(skill, block.getLocation(), "active_bfs"));
      }
    } finally {
      breakingInProgress.remove(pos);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onLeafDamage(BlockDamageEvent event) {
    var player = event.getPlayer();
    var block = event.getBlock();
    if (!runtime.survival(player)
        || !Tag.LEAVES.isTagged(block.getType())
        || !player.getInventory().getItemInMainHand().getType().name().endsWith("_AXE")) {
      return;
    }
    if (!runtime.isPerkActive(player.getUniqueId(), Skill.WOODCUTTING, "woodcutting_leaf_blower")
        || !runtime.canBreak(player, block)) {
      return;
    }
    event.setInstaBreak(true);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onConsumeProduce(PlayerItemConsumeEvent event) {
    var player = event.getPlayer();
    if (!runtime.survival(player) || !SkillActivities.isRawProduce(event.getItem().getType())) {
      return;
    }
    var id = player.getUniqueId();
    if (!runtime.isPerkActive(id, Skill.HERBALISM, "herbalism_spec1_forager")) {
      return;
    }
    float bonus =
        (float) (SkillPerks.cookingSaturationBonus(runtime.perkLevel(id, Skill.HERBALISM)) * 0.5);
    player.setSaturation(Math.min(player.getFoodLevel(), player.getSaturation() + bonus));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFish(PlayerFishEvent event) {
    var player = event.getPlayer();
    if (!runtime.survival(player)) {
      return;
    }
    if (event.getState() == PlayerFishEvent.State.FISHING) {
      applyMasterAngler(player, event);
      return;
    }
    if (event.getState() != PlayerFishEvent.State.CAUGHT_FISH
        || (event.getCaught() instanceof Item item && CustomItems.isCustom(item.getItemStack()))) {
      return;
    }
    abilities.triggerIfArmed(player, Skill.FISHING);
    var active = abilities.activeAbility(player.getUniqueId(), Skill.FISHING).orElse(null);
    int xp = runtime.config().xpValues().adventure().fishingCatch();
    runtime.award(
        player,
        Skill.FISHING,
        xp,
        SkillRuntime.XpContext.at(Skill.FISHING, player.getLocation(), "fishing"));
    int level = runtime.perkLevel(player.getUniqueId(), Skill.FISHING);
    boolean boosted =
        active != null
            && ("masters_cast".equals(active.id())
                || "deep_trawl".equals(active.id())
                || "storm_lure".equals(active.id()));
    if (event.getCaught() instanceof Item caught) {
      if (doubles(caught.getItemStack())
          && runtime.context().random().nextDouble() < SkillPerks.extraDropChance(level)) {
        caught.getWorld().dropItemNaturally(caught.getLocation(), caught.getItemStack().clone());
      }
      TreasureTable.rollFishing(level, boosted, runtime.context().random())
          .ifPresent(drop -> {
            var item = runtime.treasureMaterializer().materialize(drop, runtime.context().random());
            caught.getWorld().dropItemNaturally(caught.getLocation(), item);
          });
    }
  }

  /**
   * Whether a second one of {@code caught} may drop. Items the plugin makes carry its data and are
   * never copied, except its fish, which are still ordinary fish.
   */
  private static boolean doubles(ItemStack caught) {
    return Tag.ITEMS_FISHES.isTagged(caught.getType())
        || caught.getPersistentDataContainer().isEmpty();
  }

  private void applyMasterAngler(Player player, PlayerFishEvent event) {
    var id = player.getUniqueId();
    boolean masterAngler = runtime.isPerkActive(id, Skill.FISHING, "fishing_master_angler");
    boolean mastersCast =
        abilities
            .activeAbility(id, Skill.FISHING)
            .map(a -> "masters_cast".equals(a.id()))
            .orElse(false);
    if (!masterAngler && !mastersCast) {
      return;
    }
    double reduction = mastersCast ? 0.35 : runtime.perkLevel(id, Skill.FISHING) / 4000.0;
    var hook = event.getHook();
    int minWait = Math.max(20, (int) Math.round(hook.getMinWaitTime() * (1.0 - reduction)));
    int maxWait =
        Math.max(minWait + 20, (int) Math.round(hook.getMaxWaitTime() * (1.0 - reduction)));
    hook.setMinWaitTime(minWait);
    hook.setMaxWaitTime(maxWait);
  }

  private void dropExtraIfTriggered(DropTarget target, @Nullable ActiveAbility active) {
    int level = runtime.perkLevel(target.player().getUniqueId(), target.skill());
    double chance = SkillPerks.extraDropChance(level);
    if (active != null && isDropBoostActive(active.id())) {
      chance = Math.min(1.0, chance + 0.50);
    }
    if (runtime.context().random().nextDouble() >= chance) {
      return;
    }
    var location = target.location();
    for (var drop : target.drops()) {
      if (!CustomItems.isCustom(drop)) {
        location.getWorld().dropItemNaturally(location, drop);
      }
    }
  }

  private static boolean isDropBoostActive(String abilityId) {
    return "super_breaker".equals(abilityId)
        || "timber_rush".equals(abilityId)
        || "forest_bounty".equals(abilityId)
        || "green_terra".equals(abilityId);
  }
}
