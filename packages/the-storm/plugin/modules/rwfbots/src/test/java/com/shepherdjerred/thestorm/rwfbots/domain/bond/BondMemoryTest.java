package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Covers deterministic memory salience, human-readable descriptions, and merge/cap ordering. */
final class BondMemoryTest {

  private static final UUID PLAYER = UUID.fromString("00000000-0000-0000-0000-000000000002");
  private static final Instant T0 = Instant.parse("2026-10-03T12:00:00Z");

  @Test
  void salienceFormulaMatchesSpecificationAcrossKinds() {
    assertThat(BondMemory.salienceOf(BondMemory.Kind.LAST_STAND, 10, "")).isEqualTo(250);
    assertThat(BondMemory.salienceOf(BondMemory.Kind.CLUTCH_WIN, 1, "")).isEqualTo(180);
    assertThat(BondMemory.salienceOf(BondMemory.Kind.CLUTCH_SAVE, 2, "BOT_SAVED")).isEqualTo(180);
    assertThat(BondMemory.salienceOf(BondMemory.Kind.CLUTCH_SAVE, 6, "BOT_SAVED")).isEqualTo(140);
    assertThat(BondMemory.salienceOf(BondMemory.Kind.CO_PLANT, 1, "BOMB")).isEqualTo(120);
    assertThat(BondMemory.salienceOf(BondMemory.Kind.CO_PLANT, 1, "NUKE")).isEqualTo(150);
    assertThat(BondMemory.salienceOf(BondMemory.Kind.CO_DEFUSE, 1, "NUKE")).isEqualTo(150);
    assertThat(BondMemory.salienceOf(BondMemory.Kind.RIVAL_DUEL, 3, "BOT_WON")).isEqualTo(120);
  }

  @Test
  void descriptionsFormatMapNamesAndDetailsCleanly() {
    var stand =
        new BondMemory("m1", PLAYER, "ash", BondMemory.Kind.LAST_STAND, 250, "castle", 10, "", T0);
    assertThat(stand.describe()).isEqualTo("Held off 10 enemies together on Castle");

    var nuke =
        new BondMemory(
            "m2", PLAYER, "ash", BondMemory.Kind.CO_DEFUSE, 150, "floating-isles", 1, "NUKE", T0);
    assertThat(nuke.describe()).isEqualTo("Defused the nuke together on Floating Isles");
  }

  @Test
  void mergeDeduplicatesSameKindAndMapSortsDeterministicallyAndCaps() {
    var standOld =
        new BondMemory("id-b", PLAYER, "ash", BondMemory.Kind.LAST_STAND, 160, "castle", 4, "", T0);
    var standBetter =
        new BondMemory(
            "id-a",
            PLAYER,
            "ash",
            BondMemory.Kind.LAST_STAND,
            250,
            "castle",
            10,
            "",
            T0.plusSeconds(30));
    var clutchWin =
        new BondMemory(
            "id-c",
            PLAYER,
            "ash",
            BondMemory.Kind.CLUTCH_WIN,
            180,
            "valley",
            1,
            "",
            T0.plusSeconds(10));
    var tieLater =
        new BondMemory(
            "id-z",
            PLAYER,
            "ash",
            BondMemory.Kind.CLUTCH_SAVE,
            180,
            "valley",
            2,
            "BOT_SAVED",
            T0.plusSeconds(20));
    var lowDuel =
        new BondMemory(
            "id-d",
            PLAYER,
            "ash",
            BondMemory.Kind.RIVAL_DUEL,
            100,
            "fjords",
            1,
            "BOT_WON",
            T0.plusSeconds(40));

    var merged =
        BondMemory.merge(List.of(standOld, clutchWin), List.of(standBetter, tieLater, lowDuel), 3);
    assertThat(merged).hasSize(3);
    assertThat(merged.get(0).kind()).isEqualTo(BondMemory.Kind.LAST_STAND);
    assertThat(merged.get(0).detailCount()).isEqualTo(10);
    assertThat(merged.get(0).salience()).isEqualTo(250);
    assertThat(merged.get(0).recordedAt()).isEqualTo(T0.plusSeconds(30));
    assertThat(merged.get(1).kind()).isEqualTo(BondMemory.Kind.CLUTCH_SAVE);
    assertThat(merged.get(2).kind()).isEqualTo(BondMemory.Kind.CLUTCH_WIN);
  }
}
