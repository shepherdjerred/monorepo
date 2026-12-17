package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.qol.domain.beacon.BeaconEffects;
import com.shepherdjerred.thestorm.qol.domain.beacon.BeaconPyramid;
import java.util.OptionalInt;
import org.bukkit.Tag;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.inventory.view.BeaconView;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;

/**
 * Drops stored beacon effects that the beacon's pyramid cannot power when a player opens it. A
 * vanilla client presets the beacon screen with the stored effects; confirming effects above the
 * beacon's tier makes the server disconnect the player for invalid beacon effects. Beacons whose
 * pyramid was removed (or that predate it) kept their old effects, so this repairs them at the
 * moment they are used. The tier is computed from the blocks, never from the menu, so an intact
 * pyramid whose beacon has not ticked since its chunk loaded keeps its effects. Main thread only.
 */
final class BeaconRepair implements Listener {

  private final QolRuntime runtime;

  BeaconRepair(QolRuntime runtime) {
    this.runtime = runtime;
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onOpen(InventoryOpenEvent event) {
    if (!(event.getView() instanceof BeaconView view)) {
      return;
    }
    var location = view.getTopInventory().getLocation();
    if (location == null) {
      return;
    }
    var beacon = location.getBlock();
    var tier = pyramidTier(beacon);
    if (tier.isEmpty()) {
      return;
    }
    var primary = view.getPrimaryEffect();
    var secondary = view.getSecondaryEffect();
    var stored = new BeaconEffects.Selection(key(primary), key(secondary));
    var repaired = BeaconEffects.normalize(stored, tier.getAsInt());
    if (repaired.equals(stored)) {
      return;
    }
    view.setPrimaryEffect(repaired.primary() == null ? null : primary);
    view.setSecondaryEffect(repaired.secondary() == null ? null : secondary);
    runtime
        .logger()
        .info(
            "beacon-effects-normalized player={} at={} {} {} {} tier={} from={}/{} to={}/{}",
            event.getPlayer().getName(),
            beacon.getWorld().getName(),
            beacon.getX(),
            beacon.getY(),
            beacon.getZ(),
            tier.getAsInt(),
            stored.primary(),
            stored.secondary(),
            repaired.primary(),
            repaired.secondary());
    if (event.getPlayer() instanceof Player player) {
      Say.info(
          player,
          Say.BEACON,
          "This beacon's pyramid can't power its old effects, so they were cleared. Pick new ones.");
    }
  }

  private static OptionalInt pyramidTier(Block beacon) {
    var world = beacon.getWorld();
    return BeaconPyramid.tier(
        (dx, dy, dz) -> {
          var x = beacon.getX() + dx;
          var z = beacon.getZ() + dz;
          if (!world.isChunkLoaded(x >> 4, z >> 4)) {
            return BeaconPyramid.Cell.UNLOADED;
          }
          var type = world.getBlockAt(x, beacon.getY() + dy, z).getType();
          return Tag.BEACON_BASE_BLOCKS.isTagged(type)
              ? BeaconPyramid.Cell.BASE
              : BeaconPyramid.Cell.OTHER;
        },
        beacon.getY() - world.getMinHeight());
  }

  private static @Nullable String key(@Nullable PotionEffectType effect) {
    return effect == null ? null : effect.getKey().toString();
  }
}
