package com.shepherdjerred.thestorm.war.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.Hud;
import com.shepherdjerred.thestorm.war.domain.Headcount;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.War;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** What a war looks like to the people in it: a boss bar, the chunk underfoot and its borders. */
final class WarDisplay {

  private static final int BORDER_RANGE = 2;
  private static final int CHUNK = 16;
  private static final int STEP = 2;
  private static final int SURFACE_RANGE = 12;
  private static final Color RED = Color.fromRGB(0xFF4040);
  private static final Color BLUE = Color.fromRGB(0x4080FF);
  private static final Color YELLOW = Color.fromRGB(0xFFD040);

  private final Hud hud;
  private final BossBar bar =
      BossBar.bossBar(Component.empty(), 0, BossBar.Color.RED, BossBar.Overlay.NOTCHED_10);

  WarDisplay(Hud hud) {
    this.hud = hud;
  }

  void show(Player player) {
    hud.bossBars().show(player, bar);
  }

  void hide(Player player) {
    hud.bossBars().hide(player, bar);
    hud.actionBars().clear(player.getUniqueId(), ActionBarChannel.Source.ARENA);
  }

  void update(War war) {
    var conquest = war.conquest();
    var held = conquest.held(Side.ATTACKERS);
    bar.progress(Math.clamp((float) held / conquest.needed(), 0f, 1f));
    bar.name(
        Component.text(
            WarCopy.bar(
                String.valueOf(held),
                String.valueOf(conquest.needed()),
                String.valueOf(war.army(Side.ATTACKERS).left()),
                String.valueOf(war.army(Side.DEFENDERS).left()),
                clock(war.secondsLeft()))));
  }

  private static String clock(double seconds) {
    var whole = (int) Math.ceil(seconds);
    var rest = whole % 60;
    return whole / 60 + (rest < 10 ? ":0" : ":") + rest;
  }

  /** Tells {@code player}, on {@code side}, about the chunk they stand in. */
  void underfoot(Player player, Side side, War war, Map<Tile, Headcount> standing) {
    var at = requireNonNull(player.getLocation());
    var tile = Tile.at(at.getBlockX(), at.getBlockZ());
    hud.actionBars().show(player, ActionBarChannel.Source.ARENA, line(tile, side, war, standing));
  }

  private static Component line(Tile tile, Side side, War war, Map<Tile, Headcount> standing) {
    var conquest = war.conquest();
    var holder = conquest.holder(tile);
    if (holder.isEmpty()) return text(WarCopy.tileOutside(), NamedTextColor.GRAY);
    var ours = holder.filter(side::equals).isPresent();
    var count = standing.getOrDefault(tile, Headcount.NOBODY);
    var progress = conquest.progress(tile);
    var taker = ours ? side.other() : side;
    if (count.attackers() > 0
        && count.attackers() == count.defenders()
        && conquest.open(taker, tile)) {
      return text(WarCopy.tileContested(), NamedTextColor.YELLOW);
    }
    if (progress > 0) {
      var percent = String.valueOf(Math.round(progress * 100));
      return ours
          ? text(WarCopy.tileLosing(percent), NamedTextColor.RED)
          : text(WarCopy.tileTaking(percent), NamedTextColor.GREEN);
    }
    if (ours) return text(WarCopy.tileOurs(), NamedTextColor.GREEN);
    return conquest.open(side, tile)
        ? text(WarCopy.tileOpen(), NamedTextColor.GOLD)
        : text(WarCopy.tileClosed(), NamedTextColor.GRAY);
  }

  private static Component text(String text, TextColor color) {
    return Component.text(text, color);
  }

  /** Draws the edges of nearby chunks in their holder's colour, yellow while one is being taken. */
  void borders(Player player, War war) {
    var at = requireNonNull(player.getLocation());
    var here = Tile.at(at.getBlockX(), at.getBlockZ());
    for (var x = here.x() - BORDER_RANGE; x <= here.x() + BORDER_RANGE; x++) {
      for (var z = here.z() - BORDER_RANGE; z <= here.z() + BORDER_RANGE; z++) {
        var tile = new Tile(x, z);
        var color = color(war, tile);
        if (color == null) continue;
        for (var n = 0; n < CHUNK; n += STEP) {
          // Just inside the edge, so neighbours' colours run side by side.
          dot(player, color, tile.minBlockX() + n + 0.5, tile.minBlockZ() + 0.3);
          dot(player, color, tile.minBlockX() + n + 0.5, tile.minBlockZ() + CHUNK - 0.3);
          dot(player, color, tile.minBlockX() + 0.3, tile.minBlockZ() + n + 0.5);
          dot(player, color, tile.minBlockX() + CHUNK - 0.3, tile.minBlockZ() + n + 0.5);
        }
      }
    }
  }

  private static @Nullable Color color(War war, Tile tile) {
    Optional<Side> holder = war.conquest().holder(tile);
    if (holder.isEmpty()) return null;
    if (war.conquest().progress(tile) > 0) return YELLOW;
    return holder.orElseThrow() == Side.ATTACKERS ? RED : BLUE;
  }

  private static void dot(Player player, Color color, double x, double z) {
    var feet = requireNonNull(player.getLocation()).getY();
    var surface =
        player.getWorld().getHighestBlockYAt((int) Math.floor(x), (int) Math.floor(z)) + 1.2;
    var y = Math.abs(surface - feet) <= SURFACE_RANGE ? surface : feet + 0.5;
    player.spawnParticle(
        Particle.DUST, x, y, z, 1, 0, 0, 0, 0, new Particle.DustOptions(color, 1.4f));
  }
}
