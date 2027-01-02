package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.sndbots.domain.work.BreakTime;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.SoundGroup;
import org.bukkit.block.Block;
import org.bukkit.block.TileState;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** {@link Masonry} as the server has it. */
final class VanillaMasonry implements Masonry {

  private static final double SEEN_FROM = 32;
  private static final int DUST = 32;
  private static final double SPREAD = 0.25;

  private final Set<Material> holders =
      Arrays.stream(Material.values())
          .filter(type -> !type.isLegacy() && type.isBlock())
          .filter(type -> type.createBlockData().createBlockState() instanceof TileState)
          .collect(Collectors.toUnmodifiableSet());

  /** A stack of each tool that somebody has asked about; nobody changes them. */
  private final Map<Material, ItemStack> tools = new EnumMap<>(Material.class);

  VanillaMasonry() {
    for (var type : Material.values()) {
      if (!type.isLegacy() && Toolbox.isTool(type)) tools.put(type, new ItemStack(type));
    }
    tools.put(Material.AIR, ItemStack.empty());
  }

  @Override
  public double perTick(BlockData data, Material tool) {
    var held = tools.get(tool);
    if (held == null) throw new IllegalArgumentException(tool + " is no tool");
    return BreakTime.perTick(
        data.getMaterial().getHardness(),
        data.getDestroySpeed(held, true),
        !data.requiresCorrectToolForDrops() || data.isPreferredTool(held));
  }

  @Override
  public double perTick(Block block, Player body) {
    return block.getBreakSpeed(body);
  }

  @Override
  public boolean yields(BlockData data) {
    return data.isReplaceable();
  }

  @Override
  public boolean holds(Material type) {
    return holders.contains(type);
  }

  @Override
  public void crack(Block block, double done, int by) {
    var at = block.getLocation();
    for (var viewer : at.getNearbyPlayers(SEEN_FROM, Humans::isHuman)) {
      viewer.sendBlockDamage(at, (float) done, by);
    }
  }

  @Override
  public void strike(Block block) {
    var sounds = sounds(block);
    play(block, sounds.getHitSound(), new Tone((sounds.getVolume() + 1) / 8, 0.5F));
  }

  @Override
  public void shatter(Block block) {
    var sounds = sounds(block);
    play(block, sounds.getBreakSound(), new Tone((sounds.getVolume() + 1) / 2, 0.8F));
    block
        .getWorld()
        .spawnParticle(
            Particle.BLOCK,
            block.getLocation().add(0.5, 0.5, 0.5),
            DUST,
            SPREAD,
            SPREAD,
            SPREAD,
            block.getBlockData());
  }

  @Override
  public void settle(Block block) {
    var sounds = sounds(block);
    play(block, sounds.getPlaceSound(), new Tone((sounds.getVolume() + 1) / 2, 0.8F));
  }

  private static SoundGroup sounds(Block block) {
    return block.getBlockData().getSoundGroup();
  }

  private record Tone(float volume, float pitch) {}

  private static void play(Block block, Sound sound, Tone tone) {
    block
        .getWorld()
        .playSound(
            block.getLocation().add(0.5, 0.5, 0.5),
            sound,
            tone.volume(),
            sounds(block).getPitch() * tone.pitch());
  }
}
