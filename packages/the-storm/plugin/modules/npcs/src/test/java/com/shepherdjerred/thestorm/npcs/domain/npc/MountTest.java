package com.shepherdjerred.thestorm.npcs.domain.npc;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import org.junit.jupiter.api.Test;

final class MountTest {

  @Test
  void parsesAndDescribesNoneHorseAndBoat() {
    assertThat(Mount.parse("none")).isEqualTo(Result.ok(new Mount.None()));
    assertThat(new Mount.None().describe()).isEqualTo("none");

    var horse =
        new Mount.Horse(
            Mount.Horse.Color.DARK_BROWN, Mount.Horse.Style.WHITE_DOTS, Mount.Horse.Armor.DIAMOND);
    assertThat(Mount.parse("horse:dark_brown/white_dots/diamond")).isEqualTo(Result.ok(horse));
    assertThat(horse.describe()).isEqualTo("horse:dark_brown/white_dots/diamond");

    for (var wood : Mount.Boat.Wood.values()) {
      var expected = new Mount.Boat(wood);
      assertThat(Mount.parse("boat:" + wood.id())).isEqualTo(Result.ok(expected));
      assertThat(expected.describe()).isEqualTo("boat:%s", wood.id());
    }
  }

  @Test
  void rejectsMalformedSpecsAndUnknownEnums() {
    assertThat(Mount.parse("")).isInstanceOf(Result.Err.class);
    assertThat(Mount.parse("minecart")).isInstanceOf(Result.Err.class);
    assertThat(Mount.parse("horse:brown/none")).isInstanceOf(Result.Err.class);
    assertThat(Mount.parse("horse:purple/none/none")).isInstanceOf(Result.Err.class);
    assertThat(Mount.parse("horse:brown/striped/none")).isInstanceOf(Result.Err.class);
    assertThat(Mount.parse("horse:brown/none/netherite")).isInstanceOf(Result.Err.class);
    assertThat(Mount.parse("boat:ebony")).isInstanceOf(Result.Err.class);
  }
}
