package com.shepherdjerred.thestorm.messages.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.NpcNames;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.messages.domain.DeathCatalog;
import com.shepherdjerred.thestorm.messages.domain.DeathCause;
import com.shepherdjerred.thestorm.messages.domain.DeathSpamLimiter;
import com.shepherdjerred.thestorm.messages.domain.DeathTones;
import com.shepherdjerred.thestorm.messages.domain.TemplatePool;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Random;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class DeathMessageListenerTest {
  private ServerMock server;
  private PlayerMock alex;
  private PlayerMock robin;
  private SealedWorlds sealed;
  private boolean arena;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    alex = server.addPlayer("Alex");
    robin = server.addPlayer("Robin");
    sealed = new SealedWorlds();
    var listener =
        new DeathMessageListener(
            catalog(),
            DeathSpamLimiter.of(1, Duration.ofMinutes(1)),
            new DeathMessageListener.Sources(
                new Random(1), InstantSource.fixed(Instant.EPOCH), new NpcNames()),
            new DeathMessageListener.Survival(sealed, ignored -> arena));
    server.getPluginManager().registerEvents(listener, MockBukkit.createMockPlugin());
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aShotThenFallChangesTheLineAndASecondDeathOnlyChangesTheScreen() {
    shoot();
    var first = fall();
    assertThat(plain(first.deathMessage())).contains("Alex fell after Robin shot them.");
    var second = fall();
    assertThat(second.deathMessage()).isNull();
    assertThat(plain(second.deathScreenMessageOverride())).isEqualTo("Alex died by fall.");
  }

  @Test
  void aCancelledArrowDoesNotSupplyAnAttacker() {
    server
        .getPluginManager()
        .registerEvents(new CancelDamage(), MockBukkit.createMockPlugin("Protection"));
    shoot();
    assertThat(plain(fall().deathScreenMessageOverride())).isEqualTo("Alex died by fall.");
  }

  public static final class CancelDamage implements Listener {
    @EventHandler
    public void cancel(EntityDamageEvent event) {
      event.setCancelled(true);
    }
  }

  @Test
  void sealedWorldsAndArenaSessionsKeepOwnershipOfDeathText() {
    arena = true;
    assertThat(fall().deathMessage()).isEqualTo(Component.text("original"));
    arena = false;
    sealed.seal(alex.getWorld());
    assertThat(fall().deathMessage()).isEqualTo(Component.text("original"));
    sealed.unseal(alex.getWorld().getName());
    assertThat(plain(fall().deathMessage())).contains("Alex died by fall.");
  }

  private void shoot() {
    alex.simulateDamage(
        1,
        DamageSource.builder(DamageType.ARROW)
            .withDirectEntity(robin)
            .withCausingEntity(robin)
            .build());
  }

  private PlayerDeathEvent fall() {
    var event =
        new PlayerDeathEvent(
            alex,
            DamageSource.builder(DamageType.FALL).build(),
            new ArrayList<>(),
            0,
            Component.text("original"),
            false);
    event.setShowDeathMessages(true);
    server.getPluginManager().callEvent(event);
    return event;
  }

  private static String plain(
      net.kyori.adventure.text.@org.jspecify.annotations.Nullable Component message) {
    return PlainTextComponentSerializer.plainText()
        .serialize(java.util.Objects.requireNonNull(message));
  }

  private static DeathCatalog catalog() {
    var pools = new HashMap<String, DeathTones>();
    for (var cause : DeathCause.values()) {
      pools.put("cause." + cause.key(), tones("{player} died by " + cause.key() + "."));
    }
    pools.put("npc.any", tones("{player} met an NPC."));
    pools.put("mob.any", tones("{player} met a mob."));
    pools.put("player.any", tones("{player} met their equal."));
    pools.put("sequence.shot.fall", tones("{player} fell after {killer} shot them."));
    return new DeathCatalog(pools);
  }

  private static DeathTones tones(String message) {
    var pool = TemplatePool.parse(List.of(message));
    return new DeathTones(pool, pool, pool);
  }
}
