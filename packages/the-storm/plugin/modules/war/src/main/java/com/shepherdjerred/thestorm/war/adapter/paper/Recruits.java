package com.shepherdjerred.thestorm.war.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.BiFunction;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** The players in a war. */
final class Recruits {

  private static final float EAST = -90;
  private static final float WEST = 90;

  private final Setup setup;
  private final Map<UUID, Recruit> recruits = new LinkedHashMap<>();

  Recruits(Setup setup) {
    this.setup = setup;
  }

  Recruit add(Player player, @Nullable Side side) {
    var recruit = new Recruit(player, side);
    recruits.put(player.getUniqueId(), recruit);
    return recruit;
  }

  Optional<Recruit> remove(Player player) {
    return Optional.ofNullable(recruits.remove(player.getUniqueId()));
  }

  boolean has(UUID fighter) {
    return recruits.containsKey(fighter);
  }

  Collection<Recruit> all() {
    return List.copyOf(recruits.values());
  }

  /** The side {@code fighter} is on; nothing for spectators and strangers. */
  Optional<Side> side(UUID fighter) {
    return Optional.ofNullable(recruits.get(fighter))
        .flatMap(recruit -> Optional.ofNullable(recruit.side()));
  }

  /** The players fighting for {@code side} right now. */
  List<Player> of(Side side) {
    return recruits.values().stream()
        .filter(recruit -> recruit.side() == side && !recruit.down())
        .map(Recruit::player)
        .toList();
  }

  /** Where each of {@code side}'s players is. */
  Map<UUID, Spot> spots(Side side) {
    var spots = new LinkedHashMap<UUID, Spot>();
    for (var player : of(side)) {
      var at = requireNonNull(player.getLocation());
      spots.put(player.getUniqueId(), new Spot(at.getX(), at.getY(), at.getZ()));
    }
    return spots;
  }

  /** Arms {@code recruit} for {@code side} and puts them at {@code at}. */
  void muster(Recruit recruit, Side side, Location at) {
    // Attackers come from the west, so each side starts looking at the other.
    at.setYaw(side == Side.ATTACKERS ? EAST : WEST);
    recruit.fight(at);
    var bombs = setup.config().arms().explosives().bombBow().potencies();
    setup.kits().arm(recruit.player(), side, bombs.getFirst());
  }

  /** {@code player} was beaten: they sit out for a few seconds. */
  void fall(Player player) {
    var recruit = recruits.get(player.getUniqueId());
    if (recruit == null || recruit.side() == null || recruit.down()) return;
    var seconds = setup.config().rules().joining().respawnSeconds();
    recruit.fall(seconds);
    player.sendMessage(info(WarCopy.fallen(String.valueOf(seconds))));
  }

  /** Brings back whoever has waited long enough, where {@code muster} says. */
  void reinforce(double seconds, BiFunction<Side, UUID, Location> muster) {
    for (var recruit : all()) {
      var side = recruit.side();
      if (side != null && recruit.waited(seconds)) {
        muster(recruit, side, muster.apply(side, recruit.player().getUniqueId()));
      }
    }
  }

  void tell(UUID player, String text) {
    Optional.ofNullable(recruits.get(player))
        .ifPresent(recruit -> recruit.player().sendMessage(info(text)));
  }

  void tell(String text) {
    recruits.values().forEach(recruit -> recruit.player().sendMessage(info(text)));
  }

  private static Component info(String text) {
    return HouseStyle.info(WarCopy.label(), Component.text(text));
  }
}
