package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.domain.Guide;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.CompassMeta;

/** Compasses that point to a landmark with an event. */
final class Compasses {
  private final World world;
  private final List<Guide.Goal> goals;

  Compasses(World world, List<Guide.Goal> goals) {
    this.world = world;
    this.goals = List.copyOf(goals);
  }

  /** To the nearest landmark that is not in {@code won}. */
  Optional<ItemStack> next(Set<String> won, Location from) {
    return Guide.next(goals, won, new Spot(from.getX(), from.getY(), from.getZ()))
        .map(this::compass);
  }

  private ItemStack compass(Guide.Goal goal) {
    var at = goal.at();
    var compass = new ItemStack(Material.COMPASS);
    compass.editMeta(
        CompassMeta.class,
        meta -> {
          meta.setLodestone(new Location(world, at.x(), at.y(), at.z()));
          // There is no lodestone there, and the needle still has to point.
          meta.setLodestoneTracked(false);
          meta.itemName(Component.text(LandmarksCopy.guideName(goal.name()), NamedTextColor.AQUA));
          meta.lore(List.of(plain(LandmarksCopy.guideLore((int) at.x(), (int) at.z()))));
        });
    return compass;
  }

  private static Component plain(String text) {
    return Component.text(text, NamedTextColor.GRAY).decoration(TextDecoration.ITALIC, false);
  }
}
