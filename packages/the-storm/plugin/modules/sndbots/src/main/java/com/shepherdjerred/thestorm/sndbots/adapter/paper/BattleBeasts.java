package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.MatchSummons;
import com.shepherdjerred.thestorm.snd.app.view.Point;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.entity.LivingEntity;

/**
 * The creatures fighting in a battle, shown to bots as a match's killstreak creatures are. Their
 * owner moves and removes them; one that is gone is forgotten here. Main thread only.
 */
final class BattleBeasts implements MatchSummons {

  private record Member(BattleBots.Beast beast, String side) {}

  private final Server server;
  private final Map<UUID, Member> members = new LinkedHashMap<>();

  BattleBeasts(Server server) {
    this.server = server;
  }

  void add(UUID entity, BattleBots.Beast beast, String side) {
    members.put(entity, new Member(beast, side));
  }

  Optional<LivingEntity> living(UUID id) {
    return members.containsKey(id)
            && server.getEntity(id) instanceof LivingEntity body
            && body.isValid()
            && !body.isDead()
        ? Optional.of(body)
        : Optional.empty();
  }

  @Override
  public List<Creature> creatures() {
    members.keySet().removeIf(id -> living(id).isEmpty());
    return members.entrySet().stream()
        .flatMap(
            entry -> living(entry.getKey()).stream().map(body -> creature(body, entry.getValue())))
        .toList();
  }

  private static Creature creature(LivingEntity body, Member member) {
    var at = Places.at(body);
    var motion = body.getVelocity();
    return new Creature(
        body.getUniqueId(),
        switch (member.beast()) {
          case GOLEM -> Kind.GOLEM;
          case WOLF -> Kind.WOLF;
        },
        body.getUniqueId(),
        member.side(),
        new Point(at.getX(), at.getY(), at.getZ()),
        new Point(motion.getX(), motion.getY(), motion.getZ()),
        body.getHealth());
  }
}
