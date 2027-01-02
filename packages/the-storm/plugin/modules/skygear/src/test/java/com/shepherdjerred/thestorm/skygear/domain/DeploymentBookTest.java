package com.shepherdjerred.thestorm.skygear.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.skygear.domain.DeploymentBook.VentProblem;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class DeploymentBookTest {

  private static final GearConfig.Vents LIMITS =
      new GearConfig.Vents("minecraft:waxed_oxidized_copper_grate", 3, 64);
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  private final DeploymentBook book = new DeploymentBook();
  private long serial;

  private Deployment vent(UUID owner, int x) {
    return new Deployment(
        new UUID(9, ++serial),
        GearKind.UPDRAFT_VENT,
        owner,
        new Deployment.Site(
            "world", new UUID(5, 5), List.of(new Piece(new Cell(x, 64, 0), LIMITS.block()))));
  }

  @Test
  void aPlayerMayHaveThreeVents() {
    for (var x = 0; x < 3; x++) {
      assertThat(book.ventProblem(LIMITS, ALICE, "world", new Cell(x * 64, 64, 0))).isEmpty();
      book.stand(vent(ALICE, x * 64));
    }

    assertThat(book.ventProblem(LIMITS, ALICE, "world", new Cell(900, 64, 0)))
        .contains(VentProblem.TOO_MANY);
    assertThat(book.ventProblem(LIMITS, BOB, "world", new Cell(900, 64, 0))).isEmpty();
  }

  @Test
  void ventsStandSixtyFourBlocksApartWhoeverOwnsThem() {
    book.stand(vent(ALICE, 0));

    assertThat(book.ventProblem(LIMITS, BOB, "world", new Cell(63, 64, 0)))
        .contains(VentProblem.TOO_CLOSE);
    assertThat(book.ventProblem(LIMITS, BOB, "world", new Cell(64, 64, 0))).isEmpty();
    assertThat(book.ventProblem(LIMITS, BOB, "wilds", new Cell(0, 64, 0))).isEmpty();
  }

  @Test
  void aSerialNumberStandsInOnePlaceOnly() {
    var built = vent(ALICE, 0);
    book.stand(built);

    assertThatThrownBy(() -> book.stand(built)).isInstanceOf(IllegalStateException.class);
  }

  @Test
  void takingOneDownFreesItsBlocksAndOwesItsOwnerTheItem() {
    var built = vent(ALICE, 20);
    book.stand(built);
    assertThat(book.at("world", new Cell(20, 64, 0))).contains(built);
    assertThat(book.in("world", 1, 0)).containsExactly(built);

    book.owe(built);

    assertThat(book.at("world", new Cell(20, 64, 0))).isEmpty();
    assertThat(book.in("world", 1, 0)).isEmpty();
    assertThat(book.owedTo(ALICE)).containsExactly(built);
    book.forget(built.id());
    assertThat(book.creditors()).isEmpty();
  }

  @Test
  void piecesSurviveBeingWrittenDown() {
    var pieces =
        List.of(
            new Piece(new Cell(-5, -60, 12), "minecraft:spruce_slab[type=top]"),
            new Piece(new Cell(3, 200, -1), "minecraft:stone"));

    assertThat(Piece.read(Piece.write(pieces))).isEqualTo(pieces);
  }
}
