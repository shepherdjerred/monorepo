package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Callouts.Call;
import com.shepherdjerred.thestorm.war.domain.Callouts.Kind;
import com.shepherdjerred.thestorm.war.domain.Commander.Plan;
import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** What players hear from the automatons near them. */
final class CalloutsTest {

  private static final UUID PLAYER = new UUID(1, 0);
  private static final UUID NEAR = new UUID(0, 1);
  private static final UUID FAR = new UUID(0, 2);
  private static final Tile HERE = new Tile(0, 2);

  private final Callouts callouts = new Callouts();
  private final War war = new War(Plain.field(5), new Army(50, 20), new Army(50, 20), 600);
  private final Map<UUID, Tile> bots = new LinkedHashMap<>();

  CalloutsTest() {
    bots.put(FAR, new Tile(-3, 2));
    bots.put(NEAR, HERE);
  }

  private List<Call> hear(double seconds, Map<Integer, Cause> causes, Task... tasks) {
    var scene = new Scene(war, Map.of(), bots, Map.of(PLAYER, HERE));
    return callouts.listen(new Plan(List.of(tasks), List.of(), causes), scene, seconds);
  }

  private static Task push(int squad, Tile to) {
    return new Task(new Aim(squad, Job.TAKE, to), Job.TAKE, to, List.of(FAR, NEAR));
  }

  @Test
  void aPushNearbyIsCalledOutOnceByWhoeverIsNearest() {
    var north = new Tile(0, 1);
    assertThat(hear(0.25, Map.of(), push(0, north)))
        .containsExactly(new Call(PLAYER, NEAR, Kind.PUSH, Bearing.NORTH));
    for (var n = 0; n < 400; n++) assertThat(hear(0.25, Map.of(), push(0, north))).isEmpty();
  }

  @Test
  void aSquadThatIsStillGatheringOrFarAwaySaysNothing() {
    var aim = new Aim(0, Job.TAKE, new Tile(0, 1));
    assertThat(hear(0.25, Map.of(), new Task(aim, Job.REGROUP, HERE, List.of(NEAR)))).isEmpty();
    assertThat(hear(0.25, Map.of(), push(1, new Tile(4, 2)))).isEmpty();
  }

  @Test
  void whateverHappensAPlayerHearsOneThingAtATime() {
    var heard = new ArrayList<Call>();
    for (var n = 0; n < 240; n++) {
      heard.addAll(hear(0.25, Map.of(), push(n, new Tile(n % 3, n % 5))));
    }
    assertThat(heard).hasSizeBetween(2, 5);
  }

  @Test
  void fallingBackMattersMoreThanGoingIn() {
    var back = new Task(new Aim(3, Job.REGROUP, HERE), Job.REGROUP, HERE, List.of(NEAR));
    assertThat(hear(0.25, Map.of(3, Cause.BEATEN), push(0, new Tile(0, 1)), back))
        .extracting(Call::kind)
        .containsExactly(Kind.BACK);
    assertThat(hear(20, Map.of(3, Cause.RECOVERED), push(0, new Tile(0, 1)))).isEmpty();
  }

  @Test
  void aPlayersSquadSaysThatItIsWithThem() {
    var aim = new Aim(-1, Job.STAY, HERE, Optional.of(PLAYER));
    assertThat(hear(0.25, Map.of(), new Task(aim, Job.STAY, HERE, List.of(NEAR))))
        .containsExactly(new Call(PLAYER, NEAR, Kind.WITH, Bearing.HERE));
    var next = new Aim(-1, Job.STAY, new Tile(1, 2), Optional.of(PLAYER));
    assertThat(hear(60, Map.of(), new Task(next, Job.STAY, new Tile(1, 2), List.of(NEAR))))
        .isEmpty();
  }

  @ParameterizedTest
  @CsvSource({
    "0, 0, HERE",
    "0, -2, NORTH",
    "1, -1, NORTHEAST",
    "3, 1, EAST",
    "2, 2, SOUTHEAST",
    "0, 1, SOUTH",
    "-1, 1, SOUTHWEST",
    "-1, 0, WEST",
    "-2, -1, NORTHWEST"
  })
  void northIsTowardsLowerZ(int x, int z, Bearing bearing) {
    assertThat(Bearing.of(new Tile(5, 5), new Tile(5 + x, 5 + z))).isEqualTo(bearing);
  }
}
