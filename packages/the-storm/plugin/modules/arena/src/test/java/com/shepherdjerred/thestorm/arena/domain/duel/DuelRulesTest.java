package com.shepherdjerred.thestorm.arena.domain.duel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Gear;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Size;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Visibility;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class DuelRulesTest {
  private static final DuelRules FAIR = DuelRules.defaults(Size.ONE, Gear.FAIR);
  private static final DuelRules BYO = DuelRules.defaults(Size.TWO, Gear.BYO);

  @Test
  void defaultsArePublicSingleLifeWithSurvivalAbilitiesOnlyForByo() {
    assertThat(FAIR.visibility()).isEqualTo(Visibility.PUBLIC);
    assertThat(FAIR.kit()).isEqualTo(FairKit.SWORD);
    assertThat(FAIR.wins()).isOne();
    assertThat(FAIR.lives()).isOne();
    assertThat(FAIR.minutes()).isEqualTo(5);
    assertThat(FAIR.respawnSeconds()).isEqualTo(3);
    assertThat(FAIR.regeneration()).isTrue();
    assertThat(FAIR.friendlyFire()).isFalse();
    assertThat(FAIR.skills()).isFalse();
    assertThat(FAIR.spells()).isFalse();
    assertThat(BYO.skills()).isTrue();
    assertThat(BYO.spells()).isTrue();
    assertThat(BYO.with("gear", "fair").with("size", "1v1")).isEqualTo(FAIR);
  }

  @Test
  void eachEditPreservesOtherRulesAndLeavesTheOriginalUntouched() {
    var custom =
        FAIR.with("visibility", "private")
            .with("size", "2v2")
            .with("gear", "byo")
            .with("lives", "5")
            .with("minutes", "10")
            .with("respawn", "0")
            .with("friendlyfire", "on")
            .with("regen", "off")
            .with("wins", "3")
            .with("skills", "off");
    assertThat(custom.size()).isEqualTo(Size.TWO);
    assertThat(custom.visibility()).isEqualTo(Visibility.PRIVATE);
    assertThat(custom.gear()).isEqualTo(Gear.BYO);
    assertThat(custom.wins()).isEqualTo(3);
    assertThat(custom.lives()).isEqualTo(5);
    assertThat(custom.minutes()).isEqualTo(10);
    assertThat(custom.respawnSeconds()).isZero();
    assertThat(custom.friendlyFire()).isTrue();
    assertThat(custom.regeneration()).isFalse();
    assertThat(custom.skills()).isFalse();
    assertThat(custom.spells()).isTrue();
    assertThat(custom.with("gear", "byo")).isEqualTo(custom);
    assertThat(custom.with("spells", "off").spells()).isFalse();
    assertThat(FAIR).isEqualTo(DuelRules.defaults(Size.ONE, Gear.FAIR));
  }

  @Test
  void allAdvertisedOptionsAreAcceptedAndFairCannotEnableAbilities() {
    DuelRules.options()
        .forEach((key, values) -> {
          var rules = key.equals("kit") ? FAIR : BYO;
          values.forEach(value -> assertThat(rules.with(key, value)).isNotNull());
        });
    assertThatIllegalArgumentException().isThrownBy(() -> FAIR.with("skills", "on"));
    assertThatIllegalArgumentException().isThrownBy(() -> FAIR.with("spells", "off"));
    assertThatIllegalArgumentException()
        .isThrownBy(() -> new DuelRules(FAIR.lobby(), FAIR.round(), BYO.combat()));
  }

  @Test
  void fairKitIdsAreStableAndTheSelectionIsPartOfTheRules() {
    assertThat(DuelRules.options().get("kit"))
        .containsExactly(
            "sword",
            "axe-and-shield",
            "spear",
            "archer",
            "crossbow",
            "skirmisher",
            "alchemist",
            "scout",
            "heavy",
            "boxer");
    assertThat(FAIR.with("kit", "archer").with("size", "2v2").kit()).isEqualTo(FairKit.ARCHER);
    assertThatIllegalArgumentException().isThrownBy(() -> BYO.with("kit", "archer"));
  }

  @ParameterizedTest
  @CsvSource({
    "size,3v3",
    "visibility,hidden",
    "gear,custom",
    "minutes,0",
    "minutes,11",
    "wins,0",
    "wins,4",
    "lives,0",
    "lives,6",
    "respawn,-1",
    "respawn,11",
    "respawn,soon",
    "friendlyfire,yes",
    "spells,true",
    "unknown,on"
  })
  void invalidEditsAreRejected(String key, String value) {
    assertThatIllegalArgumentException().isThrownBy(() -> BYO.with(key, value));
  }
}
