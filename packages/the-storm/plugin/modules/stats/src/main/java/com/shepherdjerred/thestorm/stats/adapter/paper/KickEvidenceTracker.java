package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.stats.domain.BounceClassifier;
import com.shepherdjerred.thestorm.stats.domain.KickEvidence;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import java.time.InstantSource;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.UnaryOperator;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerRegisterChannelEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Remembers, per online human, the latest events that can explain a kick. The session listener
 * reads it when a kick fires; the packet diagnostic adds rule-breaking move packets from network
 * threads, so entries are immutable values in a concurrent map.
 */
public final class KickEvidenceTracker implements Listener {

  private final InstantSource time;
  private final Map<UUID, KickEvidence> evidence = new ConcurrentHashMap<>();
  private final Map<UUID, String> brands = new ConcurrentHashMap<>();

  public KickEvidenceTracker(InstantSource time) {
    this.time = time;
  }

  /** The evidence for a player, empty when none was recorded. */
  public KickEvidence snapshot(UUID player) {
    return evidence.getOrDefault(player, KickEvidence.EMPTY);
  }

  /** Records a rule-breaking move packet; safe from any thread. Ignores players not online. */
  public void recordMoveAnomaly(UUID player, String detail) {
    var at = time.instant();
    update(player, current -> current.withMoveAnomaly(at, detail));
  }

  /** Records a kick the server forgave; safe from any thread. Ignores players not online. */
  public void recordExemption(UUID player, String detail) {
    var at = time.instant();
    update(player, current -> current.withExemption(at, detail));
  }

  /** Records why a kick the server could forgive was not; safe from any thread. */
  public void recordExemptionDenied(UUID player, String denial) {
    var at = time.instant();
    update(player, current -> current.withExemptionDenied(at, denial));
  }

  /** The client's brand and mod channel namespaces; safe from any thread. */
  public String fingerprint(UUID player) {
    var channels = snapshot(player).channels();
    return "brand="
        + brands.getOrDefault(player, "unknown")
        + " channels="
        + (channels == null ? "none" : channels);
  }

  void forget(UUID player) {
    evidence.remove(player);
    brands.remove(player);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    var brand = player.getClientBrandName();
    if (brand != null) {
      brands.put(player.getUniqueId(), BounceClassifier.sanitizeReason(brand));
    }
    evidence.put(
        player.getUniqueId(), KickEvidence.EMPTY.withChannels(player.getListeningPluginChannels()));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onChannel(PlayerRegisterChannelEvent event) {
    var player = event.getPlayer();
    var channels = player.getListeningPluginChannels();
    update(player.getUniqueId(), current -> current.withChannels(channels));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTeleport(PlayerTeleportEvent event) {
    var detail =
        event.getCause().name() + " " + place(event.getFrom()) + " -> " + place(event.getTo());
    var at = time.instant();
    update(event.getPlayer().getUniqueId(), current -> current.withTeleport(at, detail));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onRespawn(PlayerRespawnEvent event) {
    var detail = event.getRespawnReason().name() + " at " + place(event.getRespawnLocation());
    var at = time.instant();
    update(event.getPlayer().getUniqueId(), current -> current.withRespawn(at, detail));
  }

  /** Every swing, including ones protection cancelled before they landed. */
  @EventHandler(priority = EventPriority.MONITOR)
  void onAttack(PrePlayerAttackEntityEvent event) {
    String outcome;
    if (!event.willAttack()) {
      outcome = "unattackable";
    } else if (event.isCancelled()) {
      outcome = "cancelled";
    } else {
      outcome = "allowed";
    }
    var detail = event.getAttacked().getType().name() + " " + outcome;
    var at = time.instant();
    update(event.getPlayer().getUniqueId(), current -> current.withAttack(at, detail));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    if (!(event.getEntity() instanceof Player player)) {
      return;
    }
    var detail =
        event.getCause().name() + " " + String.format(Locale.ROOT, "%.1f", event.getFinalDamage());
    var at = time.instant();
    update(player.getUniqueId(), current -> current.withDamage(at, detail));
  }

  private void update(UUID player, UnaryOperator<KickEvidence> change) {
    evidence.computeIfPresent(player, (ignored, current) -> change.apply(current));
  }

  static String place(Location location) {
    var world = location.getWorld();
    return (world == null ? "unloaded" : world.getName())
        + " "
        + location.getBlockX()
        + " "
        + location.getBlockY()
        + " "
        + location.getBlockZ();
  }
}
