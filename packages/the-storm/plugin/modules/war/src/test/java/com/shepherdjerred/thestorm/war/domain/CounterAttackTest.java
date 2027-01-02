package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** What the last few defenders do about ground they have lost. */
final class CounterAttackTest {

  private static final WarConfig.Squads RULES = Maneuvers.RULES;
  private static final Tile LOST = new Tile(0, 2);

  private final War war = new War(Plain.field(5), new Army(50, 20), new Army(50, 20), 600);
  private final Map<UUID, Tile> bots = new LinkedHashMap<>();

  /** Attackers sit in the chunk they took, and come no further. */
  @ParameterizedTest
  @CsvSource({"1, 0", "1, 1", "1, 4", "2, 1", "2, 4", "3, 1", "3, 4", "4, 1", "4, 4"})
  void theLastFewDefendersGoAndTakeItBack(int left, int against) {
    war.advance(Map.of(LOST, new Headcount(1, 0)), 5);
    assertThat(war.conquest().holds(Side.ATTACKERS, LOST)).isTrue();
    var army = war.army(Side.DEFENDERS);
    while (army.waiting() > 0) {
      army.send();
      if (army.live() > left) army.lose();
    }
    var commander = new Commander(Side.DEFENDERS, Plain.FLAT, RULES);
    for (var n = 0; n < 10; n++) {
      commander.enlist(new UUID(0, n), n % 4 == 3);
      if (n < left) bots.put(new UUID(0, n), new Tile(4, 2));
    }
    var going = 0;
    for (var n = 0; n < 400 && going == 0; n++) going = step(commander, against);
    assertThat(going).isEqualTo(left);
  }

  /** Has everybody go where they are told; says how many went into the lost chunk. */
  private int step(Commander commander, int against) {
    var standing = new HashMap<Tile, Headcount>();
    standing.put(against == 0 ? new Tile(-1, 2) : LOST, new Headcount(Math.max(1, against), 0));
    var going = 0;
    for (var task : commander.plan(new Scene(war, standing, bots, List.of()), 0.25).tasks()) {
      if (task.job() == Job.TAKE && task.tile().equals(LOST)) going += task.bots().size();
      task.bots().forEach(bot -> bots.replace(bot, task.tile()));
    }
    return going;
  }
}
