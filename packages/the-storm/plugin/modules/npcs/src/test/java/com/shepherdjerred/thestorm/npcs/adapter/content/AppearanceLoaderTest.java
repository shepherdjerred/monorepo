package com.shepherdjerred.thestorm.npcs.adapter.content;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.npcs.domain.Fixtures;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentProblem;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Item;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Pet;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Slot;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class AppearanceLoaderTest {
  private final Content base =
      new Content(Map.of("rowan", Fixtures.npc("rowan")), Map.of(), Map.of(), Map.of());

  @Test
  void aReloadAttachesTheOutfitAndPetAndChangesTheBodyFingerprint(@TempDir Path folder)
      throws IOException {
    Files.writeString(
        folder.resolve(AppearanceLoader.FILE),
        """
        outfits:
          woodsman:
            npcs: [rowan]
            items: { HAND: IRON_AXE }
        pets: { rowan: DOG }
        """);

    var original = base.npc("rowan").orElseThrow();
    var updated =
        AppearanceLoader.load(folder, base)
            .fold(
                content -> content.npc("rowan").orElseThrow(),
                problems -> {
                  throw new AssertionError(problems);
                });

    assertThat(updated.appearance().equipment())
        .containsExactlyEntriesOf(Map.of(Slot.HAND, Item.IRON_AXE));
    assertThat(updated.appearance().pet()).contains(Pet.DOG);
    assertThat(updated.fingerprint()).isNotEqualTo(original.fingerprint());
  }

  @Test
  void anOutfitCannotPutAnItemInAnIncompatibleSlot(@TempDir Path folder) throws IOException {
    Files.writeString(
        folder.resolve(AppearanceLoader.FILE),
        """
        outfits:
          woodsman:
            npcs: [rowan]
            items: { FEET: IRON_AXE }
        pets: {}
        """);

    var problems = AppearanceLoader.load(folder, base).fold(content -> List.of(), errors -> errors);
    assertThat(problems).singleElement().asString().contains("IRON_AXE cannot be worn in FEET");
  }

  @Test
  void oneNpcCannotHaveTwoOutfitsAndPetsMustHaveKnownOwners(@TempDir Path folder)
      throws IOException {
    Files.writeString(
        folder.resolve(AppearanceLoader.FILE),
        """
        outfits:
          woodsman:
            npcs: [rowan]
            items: { HAND: IRON_AXE }
          lumberjack:
            npcs: [rowan]
            items: { HAND: IRON_AXE }
        pets: { stranger: CAT }
        """);

    var problems = AppearanceLoader.load(folder, base).fold(content -> List.of(), errors -> errors);
    assertThat(problems).hasSize(2);
    assertThat(problems.toString()).contains("NPC has multiple outfits: rowan", "pets.stranger");
  }

  @Test
  void aMissingPresentationManifestIsAProblem(@TempDir Path folder) {
    var problems =
        AppearanceLoader.load(folder, base)
            .fold(content -> List.<ContentProblem>of(), errors -> errors);
    assertThat(problems)
        .singleElement()
        .satisfies(problem -> {
          assertThat(problem.source()).isEqualTo(AppearanceLoader.FILE);
          assertThat(problem.message()).contains("cannot read");
        });
  }

  @Test
  void anExplicitEmptyPresentationManifestIsValid(@TempDir Path folder) throws IOException {
    Files.writeString(folder.resolve(AppearanceLoader.FILE), "outfits: {}\npets: {}\n");
    var loaded =
        AppearanceLoader.load(folder, base)
            .fold(
                content -> content,
                problems -> {
                  throw new AssertionError(problems);
                });
    assertThat(loaded.npc("rowan").orElseThrow().appearance()).isEqualTo(NpcAppearance.EMPTY);
  }
}
