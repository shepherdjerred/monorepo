package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Tools;
import com.shepherdjerred.thestorm.landmarks.app.LandmarkStore;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.loot.LootFile;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.JoinConfiguration;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.Container;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * The vaults, chests and barrels that were built with the world. Each pays every player once; the
 * vault of a landmark with an event pays for its wins instead.
 */
final class Containers implements Listener {
  private static final String VAULT = "vault";

  /** What is known of a container from its building. */
  private record Box(String place, String name) {
    /** {@code skyship-wreck} of {@code skyship-wreck-12}. */
    String kind() {
      return place.substring(0, place.lastIndexOf('-'));
    }
  }

  private record Opened(UUID player, Corner at) {}

  /** What the loot is made from and where it is written down. */
  record Stock(LootFile file, LootItems items, LandmarkStore store, Compasses compasses) {}

  private final ModuleContext context;
  private final World world;
  private final Stock stock;
  private final LandmarkEvents events;
  private final Chests chests;
  private final Map<Corner, Box> boxes = new HashMap<>();

  /** Chests that a player has emptied and that are ordinary chests for them now. */
  private final Set<Opened> emptied = new HashSet<>();

  Containers(Tools tools, Stock stock, LandmarkEvents events, Chests chests) {
    this.chests = chests;
    context = tools.context();
    world = tools.world();
    this.stock = stock;
    this.events = events;
  }

  void know(SkylandsSpots spots) {
    for (var mark : spots.marks()) {
      if (SkylandsSpots.CONTAINERS.contains(mark.name())) {
        boxes.put(mark.at(), new Box(mark.place(), mark.name()));
      }
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onUse(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (block == null || event.getAction() != Action.RIGHT_CLICK_BLOCK) return;
    if (!block.getWorld().equals(world)) return;
    var at = new Corner(block.getX(), block.getY(), block.getZ());
    var box = boxes.get(at);
    if (box == null || !block.getType().name().toLowerCase(Locale.ROOT).equals(box.name())) return;
    var player = event.getPlayer();
    if (box.name().equals(VAULT)) {
      // Never the vanilla vault, which would take any trial key.
      event.setCancelled(true);
      if (event.getHand() == EquipmentSlot.HAND) vault(player, block, box);
      return;
    }
    var table = table(box);
    if (table == null || emptied.contains(new Opened(player.getUniqueId(), at))) return;
    if (player.isSneaking() && !player.getInventory().getItemInMainHand().isEmpty()) return;
    event.setCancelled(true);
    if (event.getHand() == EquipmentSlot.HAND) chest(player, block, table);
  }

  private @Nullable String table(Box box) {
    return stock.file().containers().getOrDefault(box.kind(), Map.of()).get(box.name());
  }

  // ---- vaults --------------------------------------------------------------------------------

  private void vault(Player player, Block block, Box box) {
    var reward = stock.file().rewards().get(box.kind());
    if (reward != null) {
      claim(player, block, new Claim(box.place(), reward));
      return;
    }
    var table = table(box);
    if (table == null) {
      say(player, LandmarksCopy.vaultSealed());
      return;
    }
    open(
        player,
        block,
        fresh -> {
          if (fresh) pay(player, block, stock.items().roll(table));
          else say(player, LandmarksCopy.vaultEmptied());
        });
  }

  private record Claim(String site, LootFile.Reward reward) {}

  private void claim(Player player, Block block, Claim claim) {
    var id = player.getUniqueId();
    once(
        player,
        stock.store().take(claim.site(), id),
        owed -> {
          if (owed.nothing()) {
            say(player, nothingYet(claim.site()));
            return;
          }
          var items = new ArrayList<ItemStack>();
          for (var k = 0; k < owed.first(); k++) {
            items.addAll(stock.items().roll(claim.reward().first()));
          }
          for (var k = 0; k < owed.again(); k++) {
            items.addAll(stock.items().roll(claim.reward().again()));
          }
          if (claim.reward().guide()) guide(player, block, items);
          else pay(player, block, items);
        },
        owed -> stock.store().giveBack(claim.site(), id, owed));
  }

  /** Adds the way to a landmark that the player has never won. The rest is paid in any case. */
  private void guide(Player player, Block block, List<ItemStack> items) {
    var id = player.getUniqueId();
    var _ =
        stock
            .store()
            .wins(id)
            .whenCompleteAsync(
                (won, failure) -> {
                  if (failure != null) {
                    context.logger().error("Could not look up the wins of {}", id, failure);
                  } else {
                    stock.compasses().next(won, block.getLocation()).ifPresent(items::add);
                  }
                  pay(player, block, items);
                },
                context.scheduler().mainThread());
  }

  private String nothingYet(String site) {
    var left =
        events
            .run(site)
            .map(run -> Duration.between(context.time().instant(), run.ready()).toMinutes())
            .orElse(0L);
    return left > 0 ? LandmarksCopy.eventResting(left) : LandmarksCopy.vaultGuarded();
  }

  private void pay(Player player, Block block, List<ItemStack> items) {
    var middle = block.getLocation().toCenterLocation();
    world.playSound(middle, Sound.BLOCK_VAULT_OPEN_SHUTTER, 1, 1);
    world.playSound(middle, Sound.BLOCK_VAULT_EJECT_ITEM, 1, 1);
    world.spawnParticle(Particle.TRIAL_OMEN, middle.add(0, 0.8, 0), 20, 0.3, 0.2, 0.3, 0.02);
    var names =
        items.stream()
            .map(item ->
                (Component)
                    Component.text(item.getAmount() + " x ", NamedTextColor.GRAY)
                        .append(item.effectiveName()))
            .toList();
    player.sendMessage(
        Component.text(LandmarksCopy.vaultReward(), NamedTextColor.GOLD)
            .append(Component.space())
            .append(Component.join(JoinConfiguration.commas(true), names)));
    items.forEach(item -> Chests.give(player, item));
  }

  // ---- chests --------------------------------------------------------------------------------

  private void chest(Player player, Block block, String table) {
    open(
        player,
        block,
        fresh -> {
          emptied.add(new Opened(player.getUniqueId(), corner(block)));
          if (fresh) {
            world.playSound(block.getLocation(), Sound.BLOCK_CHEST_OPEN, 0.7F, 1);
            chests.open(player, stock.items().roll(table));
          } else if (block.getState() instanceof Container container) {
            player.openInventory(container.getInventory());
          }
        });
  }

  private static Corner corner(Block block) {
    return new Corner(block.getX(), block.getY(), block.getZ());
  }

  /** Notes that a player opened a container, then says whether it was the first time. */
  private void open(Player player, Block block, Consumer<Boolean> then) {
    var id = player.getUniqueId();
    var key = block.getX() + " " + block.getY() + " " + block.getZ();
    once(
        player,
        stock.store().open(key, id, context.time().instant()),
        then,
        fresh -> fresh ? stock.store().close(key, id) : CompletableFuture.completedFuture(null));
  }

  /**
   * Waits for the database. It answers in order, so a double click never pays twice.
   *
   * @param undo runs instead when the player has left in the meantime
   */
  private <T> void once(
      Player player,
      CompletableFuture<T> answer,
      Consumer<T> then,
      Function<T, CompletableFuture<Void>> undo) {
    var id = player.getUniqueId();
    var _ =
        answer.whenCompleteAsync(
            (value, failure) -> {
              if (failure != null) {
                context.logger().error("Could not open a container in Skylands", failure);
                say(player, LandmarksCopy.vaultWait());
              } else if (player.isOnline() && !player.isDead()) {
                then.accept(value);
              } else {
                var _ =
                    undo.apply(value)
                        .whenComplete((_, lost) -> {
                          if (lost != null) {
                            context.logger().error("Could not put back the reward of {}", id, lost);
                          }
                        });
              }
            },
            context.scheduler().mainThread());
  }

  private static void say(Player player, String text) {
    player.sendMessage(Component.text(text, NamedTextColor.GRAY));
  }
}
