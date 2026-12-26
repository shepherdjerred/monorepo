package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.NpcGiftDrops;
import com.shepherdjerred.thestorm.npcs.app.NpcActions;
import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Banter;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Gift;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientEffect;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.Vector;

/**
 * Paper runtime for light ambient NPC life: subtle proximity particles, flavor barks, nearby
 * NPC-to-NPC banter, and physical daily gift drops. Ticked once per second from {@link NpcWorld}.
 */
final class NpcAmbience {

  private static final double MOVE_THRESHOLD_SQ = 0.04;
  private static final int PICKUP_DELAY_TICKS = 10;

  /** Roughly chest height on a standing player-shaped NPC, where a tossed gift leaves its hand. */
  private static final double HAND_HEIGHT = 1.3;

  private final AmbienceConfig config;
  private final AmbientDirector director;
  private final NpcWorld world;
  private final NpcCatalog catalog;
  private final RandomGenerator random;
  private final Map<String, Material> giftMaterials;
  private final Map<String, Location> lastFeet = new HashMap<>();

  NpcAmbience(AmbienceConfig config, NpcWorld world, NpcCatalog catalog, RandomGenerator random) {
    this.config = config;
    this.director = new AmbientDirector(config, random);
    this.world = world;
    this.catalog = catalog;
    this.random = random;
    this.giftMaterials = resolveMaterials(config.gifts());
  }

  private static Map<String, Material> resolveMaterials(Map<String, Gift> gifts) {
    var resolved = new HashMap<String, Material>();
    for (var entry : gifts.entrySet()) {
      var gift = entry.getValue();
      var material = Material.matchMaterial(gift.material());
      if (material == null || !material.isItem()) {
        throw new IllegalStateException(
            "Invalid gift material for NPC " + gift.npcId() + ": " + gift.material());
      }
      resolved.put(entry.getKey(), material);
    }
    return Map.copyOf(resolved);
  }

  void registerGiftActions(NpcActions actions) {
    for (var gift : config.gifts().values()) {
      actions.register(gift.actionId(), (player, npc) -> handleGiftAction(player, gift));
    }
  }

  void tick(long tick) {
    deliverDueReplies(tick);
    emitParticles();
    offerSpontaneousGifts(tick);
    if (!triggerBanter(tick)) {
      triggerBark(tick);
    }
  }

  /** Holds chatter back from a player who just joined, whose chat is already busy. */
  void quietPlayer(UUID playerId, long tick) {
    director.markHeard(playerId, tick);
  }

  void forgetPlayer(UUID playerId) {
    director.forgetPlayer(playerId);
  }

  void shutdown() {
    lastFeet.clear();
    director.shutdown();
  }

  private void handleGiftAction(Player player, Gift gift) {
    var npc = catalog.content().npc(gift.npcId());
    if (npc.isEmpty()) {
      return;
    }
    var worldDay = AmbientDirector.worldDay(player.getWorld().getFullTime());
    if (!offerGift(player, npc.get(), gift, worldDay)) {
      player.sendMessage(HouseStyle.info(npc.get().name(), Component.text(gift.claimedMessage())));
    }
  }

  private boolean offerGift(Player player, NpcDefinition npc, Gift gift, long worldDay) {
    return GiftClaims.deliverOnce(
        player.getPersistentDataContainer(),
        gift.npcId(),
        worldDay,
        () -> deliverGift(player, npc, gift));
  }

  private void deliverGift(Player player, NpcDefinition npc, Gift gift) {
    var entity = world.entity(npc.id()).filter(LivingEntity::isValid);
    Location origin;
    if (entity.isPresent()) {
      world.face(npc.id(), player.getEyeLocation());
      origin = entity.get().getLocation().add(0, HAND_HEIGHT, 0);
    } else {
      origin = NpcWorld.feetOf(player).add(0, 1.0, 0);
    }
    var material = Objects.requireNonNull(giftMaterials.get(gift.npcId()), "gift material");
    var toPlayer = player.getEyeLocation().toVector().subtract(origin.toVector());
    var toss =
        toPlayer.lengthSquared() > 1.0e-4
            ? toPlayer.normalize().multiply(0.28).setY(0.22)
            : new Vector(0, 0.2, 0);
    var _ =
        origin
            .getWorld()
            .dropItem(
                origin,
                new ItemStack(material, gift.amount()),
                item -> {
                  NpcGiftDrops.reserve(item, player.getUniqueId());
                  item.setPickupDelay(PICKUP_DELAY_TICKS);
                  item.setVelocity(toss);
                });
    origin.getWorld().spawnParticle(Particle.HAPPY_VILLAGER, origin, 5, 0.3, 0.3, 0.3, 0.0);
    player.playSound(origin, Sound.ENTITY_VILLAGER_YES, 0.6f, 1.0f);
    player.sendMessage(HouseStyle.info(npc.name(), Component.text(gift.message())));
  }

  private void deliverDueReplies(long tick) {
    for (var reply : director.pollReplies(tick)) {
      var speech = reply.speech();
      var npc = catalog.content().npc(speech.npcId());
      var feet = world.feet(speech.npcId());
      if (npc.isEmpty() || feet.isEmpty() || !world.available(speech.npcId())) {
        continue;
      }
      var line = HouseStyle.info(npc.get().name(), Component.text(speech.line()));
      nearbyHumans(feet.get(), config.chatterRadius()).stream()
          .filter(player -> reply.audience().contains(player.getUniqueId()))
          .forEach(player -> {
            player.sendMessage(line);
            director.markHeard(player.getUniqueId(), tick);
          });
    }
  }

  private void emitParticles() {
    for (var entry : config.profiles().entrySet()) {
      var effect = entry.getValue().effect();
      if (effect == AmbientEffect.NONE) {
        continue;
      }
      var npcId = entry.getKey();
      var feet = world.feet(npcId);
      if (feet.isEmpty() || !world.available(npcId)) {
        continue;
      }
      var at = feet.get();
      if (effect == AmbientEffect.HOOF_DUST && !movedSinceLastCheck(npcId, at)) {
        continue;
      }
      if (!nearbyHumans(at, config.particleRadius()).isEmpty()) {
        spawnEffect(effect, at);
      }
    }
  }

  private boolean movedSinceLastCheck(String npcId, Location current) {
    var previous = lastFeet.put(npcId, current.clone());
    return previous != null
        && previous.getWorld().equals(current.getWorld())
        && previous.distanceSquared(current) > MOVE_THRESHOLD_SQ;
  }

  private static void spawnEffect(AmbientEffect effect, Location feet) {
    var world = feet.getWorld();
    switch (effect) {
      case NONE -> {}
      case OVEN_SMOKE ->
          world.spawnParticle(
              Particle.CAMPFIRE_COSY_SMOKE, feet.clone().add(0, 1.8, 0), 1, 0.2, 0.1, 0.2, 0.02);
      case FORGE_SPARKS ->
          world.spawnParticle(
              Particle.SMALL_FLAME, feet.clone().add(0, 1.1, 0), 2, 0.4, 0.3, 0.4, 0.01);
      case ARCANE_RUNES ->
          world.spawnParticle(Particle.ENCHANT, feet.clone().add(0, 1.6, 0), 2, 0.5, 0.5, 0.5, 0.1);
      case BREWING_WISPS ->
          world.spawnParticle(Particle.WITCH, feet.clone().add(0, 1.2, 0), 2, 0.4, 0.4, 0.4, 0.01);
      case SEA_SPRAY ->
          world.spawnParticle(Particle.SPLASH, feet.clone().add(0, 0.6, 0), 2, 0.5, 0.2, 0.5, 0.02);
      case HARVEST_MOTES ->
          world.spawnParticle(
              Particle.COMPOSTER, feet.clone().add(0, 1.1, 0), 2, 0.5, 0.4, 0.5, 0.01);
      case ARENA_GLINT ->
          world.spawnParticle(Particle.CRIT, feet.clone().add(0, 1.3, 0), 2, 0.4, 0.4, 0.4, 0.02);
      case HOOF_DUST ->
          world.spawnParticle(Particle.CLOUD, feet.clone().add(0, 0.1, 0), 2, 0.3, 0.05, 0.3, 0.01);
    }
  }

  private void offerSpontaneousGifts(long tick) {
    for (var gift : config.gifts().values()) {
      if (!gift.spontaneous() || !world.available(gift.npcId())) {
        continue;
      }
      var npc = catalog.content().npc(gift.npcId());
      var feet = world.feet(gift.npcId());
      if (npc.isEmpty() || feet.isEmpty()) {
        continue;
      }
      var worldDay = AmbientDirector.worldDay(feet.get().getWorld().getFullTime());
      for (var player : unquietHumans(feet.get(), config.giftProximityRadius(), tick)) {
        if (offerGift(player, npc.get(), gift, worldDay)) {
          director.markHeard(player.getUniqueId(), tick);
          break;
        }
      }
    }
  }

  private boolean triggerBanter(long tick) {
    var pairs = config.banter();
    if (pairs.isEmpty()) {
      return false;
    }
    var radiusSq = config.banterRadius() * config.banterRadius();
    var start = random.nextInt(pairs.size());
    for (var offset = 0; offset < pairs.size(); offset++) {
      var index = (start + offset) % pairs.size();
      if (tryBanterPair(index, pairs.get(index), radiusSq, tick)) {
        return true;
      }
    }
    return false;
  }

  private boolean tryBanterPair(int index, Banter pair, double radiusSq, long tick) {
    if (!world.available(pair.first()) || !world.available(pair.second())) {
      return false;
    }
    var firstFeet = world.feet(pair.first());
    var secondFeet = world.feet(pair.second());
    if (firstFeet.isEmpty()
        || secondFeet.isEmpty()
        || !firstFeet.get().getWorld().equals(secondFeet.get().getWorld())
        || firstFeet.get().distanceSquared(secondFeet.get()) > radiusSq) {
      return false;
    }
    var listeners = unquietHumans(firstFeet.get(), config.chatterRadius(), tick);
    if (listeners.isEmpty()) {
      return false;
    }
    var speech =
        director.tryBanter(index, tick, listeners.stream().map(Player::getUniqueId).toList());
    if (speech.isEmpty()) {
      return false;
    }
    var speaker = catalog.content().npc(speech.get().npcId());
    if (speaker.isEmpty()) {
      return false;
    }
    var line = HouseStyle.info(speaker.get().name(), Component.text(speech.get().line()));
    listeners.forEach(player -> player.sendMessage(line));
    return true;
  }

  private void triggerBark(long tick) {
    var speakers = new ArrayList<String>();
    for (var entry : config.profiles().entrySet()) {
      if (!entry.getValue().barks().isEmpty()) {
        speakers.add(entry.getKey());
      }
    }
    if (speakers.isEmpty()) {
      return;
    }
    var start = random.nextInt(speakers.size());
    for (var offset = 0; offset < speakers.size(); offset++) {
      var npcId = speakers.get((start + offset) % speakers.size());
      if (trySoloBark(npcId, tick)) {
        return;
      }
    }
  }

  private boolean trySoloBark(String npcId, long tick) {
    if (!world.available(npcId)) {
      return false;
    }
    var npc = catalog.content().npc(npcId);
    var feet = world.feet(npcId);
    if (npc.isEmpty() || feet.isEmpty()) {
      return false;
    }
    var listeners = unquietHumans(feet.get(), config.chatterRadius(), tick);
    if (listeners.isEmpty()) {
      return false;
    }
    var speech =
        director.tryBark(npcId, tick, listeners.stream().map(Player::getUniqueId).toList());
    if (speech.isEmpty()) {
      return false;
    }
    var line = HouseStyle.info(npc.get().name(), Component.text(speech.get().line()));
    listeners.forEach(player -> player.sendMessage(line));
    return true;
  }

  private List<Player> unquietHumans(Location feet, double radius, long tick) {
    return nearbyHumans(feet, radius).stream()
        .filter(player -> !director.isPlayerQuiet(player.getUniqueId(), tick))
        .toList();
  }

  private static List<Player> nearbyHumans(Location feet, double radius) {
    return feet.getWorld().getNearbyPlayers(feet, radius).stream().filter(Humans::isHuman).toList();
  }
}
