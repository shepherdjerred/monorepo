package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Snowball;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;

/**
 * Interactive seasonal keepsake items bought from event shops:
 *
 * <ul>
 *   <li>{@code winter_cocoa} — Spiced Winter Cocoa (consumable warmth buff + cures freezing)
 *   <li>{@code everfrost_bell} — Everfrost Bell (60s CD social chime buff for nearby players)
 *   <li>{@code vigil_lantern} — Vigil Keepsake Lantern (3m CD Night Vision + Resistance + thaws)
 *   <li>{@code everlasting_snowball} — Everlasting Snowball (3s CD reusable frost snowball slowing
 *       hostile mobs)
 * </ul>
 */
final class SeasonalItemsListener implements Listener {

  static final String WINTER_COCOA = "winter_cocoa";
  static final String EVERFROST_BELL = "everfrost_bell";
  static final String VIGIL_LANTERN = "vigil_lantern";
  static final String EVERLASTING_SNOWBALL = "everlasting_snowball";

  private static final Duration BELL_COOLDOWN = Duration.ofSeconds(60);
  private static final Duration LANTERN_COOLDOWN = Duration.ofMinutes(3);
  private static final Duration SNOWBALL_COOLDOWN = Duration.ofSeconds(3);
  private static final double BELL_RADIUS = 10.0;

  private final SeasonalRuntime runtime;
  private final ProductAnalytics analytics;
  private final NamespacedKey itemKey;
  private final NamespacedKey projectileKey;
  private final Map<String, Instant> cooldowns = new HashMap<>();

  SeasonalItemsListener(SeasonalRuntime runtime, ProductAnalytics analytics) {
    this.runtime = runtime;
    this.analytics = analytics;
    this.itemKey = new NamespacedKey(runtime.plugin(), "seasonal_item");
    this.projectileKey = new NamespacedKey(runtime.plugin(), "everlasting_snowball");
  }

  /** Known seasonal keepsake item specs. */
  record Spec(String id, String displayName, Material material, boolean singleLot) {}

  static Optional<Spec> spec(String id) {
    return Optional.ofNullable(
        switch (id) {
          case WINTER_COCOA ->
              new Spec(WINTER_COCOA, "Spiced Winter Cocoa", Material.HONEY_BOTTLE, false);
          case EVERFROST_BELL -> new Spec(EVERFROST_BELL, "Everfrost Bell", Material.BELL, true);
          case VIGIL_LANTERN ->
              new Spec(VIGIL_LANTERN, "Vigil Keepsake Lantern", Material.SOUL_LANTERN, true);
          case EVERLASTING_SNOWBALL ->
              new Spec(EVERLASTING_SNOWBALL, "Everlasting Snowball", Material.SNOWBALL, true);
          default -> null;
        });
  }

  /** Builds a tagged stack of the given seasonal keepsake item. */
  ItemStack createItem(String id, int amount) {
    var spec =
        spec(id).orElseThrow(() -> new IllegalArgumentException("unknown seasonal item: " + id));
    var stack = new ItemStack(spec.material(), Math.min(amount, spec.material().getMaxStackSize()));
    stack.editMeta(meta -> {
      meta.displayName(
          Component.text(spec.displayName(), NamedTextColor.AQUA)
              .decoration(TextDecoration.ITALIC, false));
      meta.lore(lore(id));
      meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
      if (!WINTER_COCOA.equals(id)) {
        meta.setEnchantmentGlintOverride(true);
      }
      meta.getPersistentDataContainer().set(itemKey, PersistentDataType.STRING, id);
    });
    return stack;
  }

  private static List<Component> lore(String id) {
    var lines =
        switch (id) {
          case WINTER_COCOA ->
              List.of(
                  "Right-click to sip warm spiced cocoa.",
                  "Grants Speed I, Regeneration I, Saturation, and cures freezing.",
                  "Winter Vigil Keepsake");
          case EVERFROST_BELL ->
              List.of(
                  "Right-click to ring a bright solstice chime (60s cooldown).",
                  "Grants Speed I & Absorption I to nearby players.",
                  "Winter Vigil Keepsake");
          case VIGIL_LANTERN ->
              List.of(
                  "Right-click to invoke Hearthlight (3m cooldown).",
                  "Grants Night Vision, Resistance I, and cures freezing.",
                  "Winter Vigil Keepsake");
          case EVERLASTING_SNOWBALL ->
              List.of(
                  "Right-click to throw an endless frosty snowball (3s cooldown).",
                  "Chills and slows hostile mobs on impact.",
                  "Winter Vigil Keepsake");
          default -> List.<String>of();
        };
    return lines.stream()
        .<Component>map(line ->
            Component.text(
                    line, line.contains("Keepsake") ? NamedTextColor.GOLD : NamedTextColor.GRAY)
                .decoration(TextDecoration.ITALIC, false))
        .toList();
  }

  @EventHandler(priority = EventPriority.HIGH)
  public void onInteract(PlayerInteractEvent event) {
    if (event.getHand() != EquipmentSlot.HAND) {
      return;
    }
    var action = event.getAction();
    if (action != Action.RIGHT_CLICK_AIR && action != Action.RIGHT_CLICK_BLOCK) {
      return;
    }
    var item = event.getItem();
    var id = itemId(item);
    if (id == null || item == null) {
      return;
    }
    event.setCancelled(true);
    var player = event.getPlayer();
    if (!runtime.eligible(player)) {
      return;
    }
    switch (id) {
      case WINTER_COCOA -> useCocoa(player);
      case EVERFROST_BELL -> useBell(player);
      case VIGIL_LANTERN -> useLantern(player);
      case EVERLASTING_SNOWBALL -> useSnowball(player);
      default -> {}
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onBlockPlace(BlockPlaceEvent event) {
    if (itemId(event.getItemInHand()) != null) {
      event.setCancelled(true);
    }
  }

  /** The reusable snowball chills enemies. It must not deal vanilla projectile damage. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onProjectileDamage(EntityDamageByEntityEvent event) {
    if (event.getDamager() instanceof Snowball snowball
        && snowball.getPersistentDataContainer().has(projectileKey, PersistentDataType.BYTE)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onProjectileHit(ProjectileHitEvent event) {
    if (!(event.getEntity() instanceof Snowball snowball)) {
      return;
    }
    if (!snowball.getPersistentDataContainer().has(projectileKey, PersistentDataType.BYTE)) {
      return;
    }
    var loc = snowball.getLocation();
    loc.getWorld().spawnParticle(Particle.SNOWFLAKE, loc, 18, 0.4, 0.4, 0.4, 0.05);
    loc.getWorld().playSound(loc, Sound.BLOCK_GLASS_BREAK, 0.6f, 1.8f);
    if (event.getHitEntity() instanceof LivingEntity target && target instanceof Enemy) {
      target.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 100, 1, true, true));
      target.setFreezeTicks(Math.max(target.getFreezeTicks(), 120));
    }
  }

  private void useCocoa(Player player) {
    var held = player.getInventory().getItemInMainHand();
    if (held.getAmount() <= 1) {
      player.getInventory().setItemInMainHand(ItemStack.empty());
    } else {
      held.setAmount(held.getAmount() - 1);
      player.getInventory().setItemInMainHand(held);
    }
    player.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, 45 * 20, 0, true, true));
    player.addPotionEffect(new PotionEffect(PotionEffectType.REGENERATION, 15 * 20, 0, true, true));
    player.addPotionEffect(new PotionEffect(PotionEffectType.SATURATION, 5 * 20, 0, true, false));
    player.setFreezeTicks(0);
    var baseLoc = player.getLocation();
    if (baseLoc != null) {
      var loc = baseLoc.add(0, 1.0, 0);
      player.getWorld().spawnParticle(Particle.FLAME, loc, 14, 0.35, 0.35, 0.35, 0.02);
      player.getWorld().spawnParticle(Particle.HEART, loc.clone().add(0, 0.4, 0), 4, 0.3, 0.2, 0.3);
      player.getWorld().playSound(loc, Sound.ENTITY_GENERIC_DRINK, 1.0f, 1.1f);
    }
    SeasonalText.success(player, "Winter Vigil", SeasonalCopy.itemCocoaUsed());
    recordUse(player, WINTER_COCOA);
  }

  private void useBell(Player player) {
    if (!tryCooldown(player, EVERFROST_BELL, "Everfrost Bell", BELL_COOLDOWN)) {
      return;
    }
    var loc = player.getLocation();
    if (loc == null) {
      return;
    }
    var world = player.getWorld();
    world.playSound(loc, Sound.BLOCK_BELL_USE, 1.4f, 1.25f);
    world.playSound(loc, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 1.0f, 1.4f);
    world.spawnParticle(Particle.SNOWFLAKE, loc.clone().add(0, 1.1, 0), 30, 1.8, 0.8, 1.8, 0.04);
    world.spawnParticle(Particle.NOTE, loc.clone().add(0, 1.5, 0), 10, 1.2, 0.4, 1.2, 0.1);
    var radiusSq = BELL_RADIUS * BELL_RADIUS;
    for (var nearby : world.getPlayers()) {
      var nearbyLoc = nearby.getLocation();
      if (nearbyLoc != null && nearbyLoc.distanceSquared(loc) <= radiusSq) {
        nearby.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, 15 * 20, 0, true, true));
        nearby.addPotionEffect(
            new PotionEffect(PotionEffectType.ABSORPTION, 15 * 20, 0, true, true));
        if (!nearby.getUniqueId().equals(player.getUniqueId())) {
          SeasonalText.info(nearby, "Winter Vigil", SeasonalCopy.itemBellHeard(player.getName()));
        }
      }
    }
    SeasonalText.success(player, "Winter Vigil", SeasonalCopy.itemBellUsed());
    recordUse(player, EVERFROST_BELL);
  }

  private void useLantern(Player player) {
    if (!tryCooldown(player, VIGIL_LANTERN, "Vigil Keepsake Lantern", LANTERN_COOLDOWN)) {
      return;
    }
    player.addPotionEffect(
        new PotionEffect(PotionEffectType.NIGHT_VISION, 60 * 20, 0, true, false));
    player.addPotionEffect(new PotionEffect(PotionEffectType.RESISTANCE, 30 * 20, 0, true, true));
    player.setFreezeTicks(0);
    var baseLoc = player.getLocation();
    if (baseLoc != null) {
      var loc = baseLoc.add(0, 1.1, 0);
      player.getWorld().spawnParticle(Particle.SOUL_FIRE_FLAME, loc, 24, 0.6, 0.6, 0.6, 0.03);
      player.getWorld().spawnParticle(Particle.END_ROD, loc, 12, 0.5, 0.7, 0.5, 0.02);
      player.getWorld().playSound(loc, Sound.BLOCK_BEACON_ACTIVATE, 0.8f, 1.5f);
    }
    SeasonalText.success(player, "Winter Vigil", SeasonalCopy.itemLanternUsed());
    recordUse(player, VIGIL_LANTERN);
  }

  private void useSnowball(Player player) {
    if (!tryCooldown(player, EVERLASTING_SNOWBALL, "Everlasting Snowball", SNOWBALL_COOLDOWN)) {
      return;
    }
    var snowball = player.launchProjectile(Snowball.class);
    snowball.getPersistentDataContainer().set(projectileKey, PersistentDataType.BYTE, (byte) 1);
    var loc = player.getLocation();
    if (loc != null) {
      player.getWorld().playSound(loc, Sound.ENTITY_SNOWBALL_THROW, 1.0f, 1.2f);
    }
    recordUse(player, EVERLASTING_SNOWBALL);
  }

  private boolean tryCooldown(Player player, String id, String label, Duration duration) {
    var now = runtime.time().instant();
    var key = player.getUniqueId() + "/" + id;
    var readyAt = cooldowns.get(key);
    if (readyAt != null && now.isBefore(readyAt)) {
      long remaining = Math.max(1L, Duration.between(now, readyAt).toSeconds() + 1L);
      SeasonalText.info(player, "Winter Vigil", SeasonalCopy.itemCooldown(remaining, label));
      return false;
    }
    // Keep active cooldowns across reconnects, retaining entries only for recent uses.
    cooldowns.values().removeIf(expiry -> !now.isBefore(expiry));
    cooldowns.put(key, now.plus(duration));
    return true;
  }

  private void recordUse(Player player, String itemId) {
    analytics.game(
        player.getUniqueId(),
        ProductAnalytics.GameEvent.SEASONAL_ITEM_USED,
        Map.of("item", itemId, "world", player.getWorld().getName()));
  }

  private @Nullable String itemId(@Nullable ItemStack item) {
    if (item == null || item.isEmpty() || !item.hasItemMeta()) {
      return null;
    }
    return item.getItemMeta().getPersistentDataContainer().get(itemKey, PersistentDataType.STRING);
  }
}
