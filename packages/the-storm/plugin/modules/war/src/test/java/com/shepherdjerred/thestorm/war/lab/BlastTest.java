package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** What blasts, and the charges that make them, do to the bodies near them. */
final class BlastTest {

  private static final WarLab.Ground GROUND = WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED);
  private static final Vec3 BLAST = new Vec3(2.5, Town.GROUND + 0.5, 26.5);

  private final Landscape land = GROUND.town().land().copy();
  private final SimBattle battle =
      new SimBattle(GROUND.brains(), GROUND.survey(), land.blocks(), 1);

  /** Has one of {@code side} stand {@code away} blocks down the street from the blast. */
  private UUID stand(Side side, double away) {
    var id = battle.enlist(new BattleBots.Recruit(side.key(), false, 0.5)).id();
    battle.spawn(id, new Spot(BLAST.x(), Town.GROUND, BLAST.z() + away));
    return id;
  }

  private Sighting see(UUID id) {
    return battle.sightings().stream()
        .filter(seen -> seen.id().equals(id))
        .findFirst()
        .orElseThrow();
  }

  private double health(UUID id) {
    return see(id).condition().health();
  }

  private double away(UUID id) {
    return see(id).stance().pos().distance(BLAST);
  }

  @Test
  void aBlastHurtsBothSidesAndTheNearestWorst() {
    var near = stand(Side.ATTACKERS, 3);
    var far = stand(Side.DEFENDERS, -5);
    var out = stand(Side.DEFENDERS, 7);
    battle.blast(BLAST, 3, Optional.empty());
    assertThat(health(near)).isLessThan(health(far));
    assertThat(health(far)).isLessThan(20);
    assertThat(health(out)).isEqualTo(20);
  }

  @Test
  void aBlastHurtsAsMuchAsVanillas() {
    var bare = stand(Side.ATTACKERS, 3);
    battle.blast(BLAST, 3, Optional.empty());
    // Half a block up and three along is 3.04 away of 6: an impact of 0.493, for 16 damage.
    assertThat(health(bare)).isCloseTo(4, within(1e-9));
  }

  @Test
  void aWallShieldsWhoeverIsBehindIt() {
    var hidden = stand(Side.ATTACKERS, 3);
    var at = BlockPos.of(BLAST);
    land.fill(at.offset(-4, 0, 1), at.offset(4, 5, 1), Stuff.WALL);
    battle.blast(BLAST, 3, Optional.empty());
    assertThat(health(hidden)).isEqualTo(20);
  }

  /** How far from a lit charge somebody two blocks from it is, a second and a half later. */
  private double later(boolean carriesIt) {
    var id = stand(Side.ATTACKERS, 2);
    var at = new Spot(BLAST.x(), Town.GROUND, BLAST.z());
    battle.avoid(List.of(new Danger(at, 6, carriesIt ? Optional.of(id) : Optional.empty())));
    for (var tick = 0; tick < 30; tick++) battle.tick();
    return away(id);
  }

  @Test
  void aBotRunsFromALitCharge() {
    assertThat(later(false)).isGreaterThan(5);
  }

  @Test
  void aBotDoesNotRunFromTheChargeItCarries() {
    assertThat(later(true)).isLessThan(5);
  }

  @Test
  void aSapperBesideAnEnemyBurnsDownItsFuseAndBlows() {
    var sapper = stand(Side.ATTACKERS, 0);
    stand(Side.DEFENDERS, 2);
    var sappers = new Sappers(new WarConfig.Satchel(3, 3, 1));
    sappers.equip(sapper);
    assertThat(sappers.dangers(battle.sightings())).isEmpty();
    assertThat(sappers.work(battle.sightings(), 0.5)).isEmpty();
    assertThat(sappers.dangers(battle.sightings()))
        .singleElement()
        .satisfies(danger -> {
          assertThat(danger.carrier()).contains(sapper);
          assertThat(danger.radius()).isEqualTo(6);
        });
    assertThat(sappers.work(battle.sightings(), 0.5)).isEmpty();
    assertThat(sappers.work(battle.sightings(), 0.5))
        .extracting(Sighting::id)
        .containsExactly(sapper);
    assertThat(sappers.dangers(battle.sightings())).isEmpty();
  }

  @Test
  void aFallenSapperTakesItsFuseWithIt() {
    var sapper = stand(Side.ATTACKERS, 0);
    stand(Side.DEFENDERS, 2);
    var sappers = new Sappers(new WarConfig.Satchel(3, 3, 1));
    sappers.equip(sapper);
    sappers.work(battle.sightings(), 0.5);
    battle.blast(BLAST, 1, Optional.of(sapper));
    sappers.fallen(sapper);
    assertThat(battle.alive(sapper)).isFalse();
    assertThat(sappers.work(battle.sightings(), 5)).isEmpty();
    assertThat(sappers.dangers(battle.sightings())).isEmpty();
  }
}
