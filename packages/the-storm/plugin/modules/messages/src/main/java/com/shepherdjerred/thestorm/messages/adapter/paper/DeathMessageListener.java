package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.NpcNames;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.messages.domain.DeathCatalog;
import com.shepherdjerred.thestorm.messages.domain.DeathFacts.Sequence;
import com.shepherdjerred.thestorm.messages.domain.DeathSpamLimiter;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import com.shepherdjerred.thestorm.messages.domain.Placeholder;
import com.shepherdjerred.thestorm.messages.domain.Template;
import io.papermc.paper.event.entity.EntityKnockbackEvent;
import io.papermc.paper.event.entity.EntityPushedByEntityAttackEvent;
import java.time.InstantSource;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.jspecify.annotations.Nullable;

/** Renders ordinary survival deaths. Hidden announcements still reach the victim's death screen. */
public final class DeathMessageListener implements Listener {
  private final DeathCatalog catalog;
  private final RecentAttacks recent = new RecentAttacks();
  private final Survival survival;
  private final Sources sources;
  private DeathSpamLimiter limiter;

  public DeathMessageListener(
      DeathCatalog catalog, DeathSpamLimiter limiter, Sources sources, Survival survival) {
    this.catalog = catalog;
    this.limiter = limiter;
    this.sources = sources;
    this.survival = survival;
  }

  /** Time for observations and spam limiting, randomness for the line, and NPC killers' names. */
  public record Sources(RandomGenerator random, InstantSource time, NpcNames npcs) {}

  /** Game ownership is checked when the event fires, since arenas can start after enable. */
  public record Survival(SealedWorlds sealed, Predicate<UUID> inArena) {
    boolean includes(Player victim) {
      return Humans.isHuman(victim)
          && !sealed.isSealed(victim.getWorld())
          && !inArena.test(victim.getUniqueId());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onDamage(EntityDamageEvent event) {
    if (event.getEntity() instanceof Player victim && event.getFinalDamage() > 0) {
      var source = event.getDamageSource();
      var kind =
          source.getDamageType().key().asString().equals("minecraft:arrow")
              ? Sequence.SHOT
              : Sequence.HIT;
      remember(victim, source.getCausingEntity(), kind);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onKnockback(EntityKnockbackEvent event) {
    if (event instanceof EntityPushedByEntityAttackEvent pushed
        && pushed.getEntity() instanceof Player victim
        && pushed.getKnockback().lengthSquared() > 0) {
      var attacker = pushed.getPushedBy();
      if (attacker instanceof Projectile projectile
          && projectile.getShooter() instanceof LivingEntity shooter) {
        attacker = shooter;
      }
      remember(victim, attacker, Sequence.KNOCKED);
    }
  }

  private void remember(Player victim, @Nullable Entity actor, Sequence kind) {
    if (actor instanceof LivingEntity living
        && !living.getUniqueId().equals(victim.getUniqueId())
        && survival.includes(victim)) {
      recent.record(
          victim.getUniqueId(),
          new RecentAttacks.Attack(
              living.getUniqueId(),
              sources.npcs().nameOf(living).orElseGet(living::name),
              kind,
              sources.time().instant(),
              victim.getTicksLived()));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onTeleport(PlayerTeleportEvent event) {
    recent.clear(event.getPlayer().getUniqueId());
  }

  @EventHandler
  public void onWorldChange(PlayerChangedWorldEvent event) {
    recent.clear(event.getPlayer().getUniqueId());
  }

  @EventHandler
  public void onRespawn(PlayerRespawnEvent event) {
    recent.clear(event.getPlayer().getUniqueId());
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    recent.clear(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onDeath(PlayerDeathEvent event) {
    var victim = event.getPlayer();
    var now = sources.time().instant();
    var prior = recent.endLife(victim.getUniqueId(), now);
    if (!survival.includes(victim)
        || !event.getShowDeathMessages()
        || event.deathMessage() == null) {
      return;
    }
    var snapshot = DeathSnapshot.capture(victim, event.getDamageSource(), prior, sources.npcs());
    var message = render(catalog.pick(snapshot.facts(), sources.random()), snapshot.names());
    var verdict = limiter.record(victim.getUniqueId(), now);
    limiter = verdict.next();
    event.deathScreenMessageOverride(message);
    event.deathMessage(
        verdict.announce() ? HouseStyle.info(MessagesCopy.labelDeaths(), message) : null);
  }

  private static Component render(Template template, Map<Placeholder, Component> names) {
    var parts =
        template.fill(
            placeholder -> name(names, placeholder).colorIfAbsent(HouseStyle.BRAND),
            Component::text);
    return Component.text().color(NamedTextColor.GRAY).append(parts).build();
  }

  private static Component name(Map<Placeholder, Component> names, Placeholder placeholder) {
    var name = names.get(placeholder);
    if (name == null) {
      throw new IllegalStateException(
          "the catalog allowed " + placeholder.token() + " where no name exists");
    }
    return name;
  }
}
