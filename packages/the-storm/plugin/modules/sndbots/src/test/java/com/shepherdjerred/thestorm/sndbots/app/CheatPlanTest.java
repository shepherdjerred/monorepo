package com.shepherdjerred.thestorm.sndbots.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** Who cheats: bots on teams with no human, or every bot when every team has a human. */
final class CheatPlanTest {

  private static final TeamId RED = new TeamId("red");
  private static final TeamId BLUE = new TeamId("blue");
  private static final TeamId GREEN = new TeamId("green");
  private static final BotCheats ALL = new BotCheats(true, true, true, true);

  @Test
  void onlyTeamsWithoutAHumanCheat() {
    var plan = CheatPlan.of(ALL, Set.of(RED, BLUE, GREEN), Set.of(RED));
    assertThat(plan.cheating()).containsExactlyInAnyOrder(BLUE, GREEN);
    assertThat(plan.superhuman(RED)).isFalse();
    assertThat(plan.wallhacks(BLUE)).isTrue();
    assertThat(plan.buffed(GREEN)).isTrue();
    assertThat(plan.unhelped()).containsExactly(RED);
    assertThat(plan.helpersOff()).isTrue();
  }

  @Test
  void whenEveryTeamHasAHumanEveryBotCheats() {
    var plan = CheatPlan.of(ALL, Set.of(RED, BLUE), Set.of(RED, BLUE));
    assertThat(plan.cheating()).containsExactlyInAnyOrder(RED, BLUE);
    assertThat(plan.unhelped()).containsExactlyInAnyOrder(RED, BLUE);
  }

  @Test
  void eachCheatAppliesOnlyWhenItIsOn() {
    var wallhacksOnly = new BotCheats(false, true, false, false);
    var plan = CheatPlan.of(wallhacksOnly, Set.of(RED, BLUE), Set.of(RED));
    assertThat(plan.wallhacks(BLUE)).isTrue();
    assertThat(plan.superhuman(BLUE)).isFalse();
    assertThat(plan.buffed(BLUE)).isFalse();
    assertThat(plan.helpersOff()).isFalse();
  }

  @Test
  void noCheatsIsNoPlan() {
    assertThat(CheatPlan.of(BotCheats.NONE, Set.of(RED, BLUE), Set.of())).isEqualTo(CheatPlan.NONE);
    assertThatThrownBy(() -> CheatPlan.of(ALL, Set.of(RED), Set.of(BLUE)))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
