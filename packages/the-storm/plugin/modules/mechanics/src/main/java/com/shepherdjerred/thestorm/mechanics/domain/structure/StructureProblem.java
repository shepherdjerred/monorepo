package com.shepherdjerred.thestorm.mechanics.domain.structure;

import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.Names;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Pos;
import java.util.List;

/** Why a structure cannot be built, found or toggled. Each explains itself to the player. */
public sealed interface StructureProblem {

  /** The explanation shown to the player. */
  String message();

  /** A structure sign turned to a diagonal has no direction to extend in. */
  record NotSquare() implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureNotSquare();
    }
  }

  /**
   * The block the structure grows from is missing or not allowed.
   *
   * @param where where the block belongs, such as "directly above or below the sign"
   * @param found what is there instead
   */
  record NoBase(String where, String found) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureNoBase(where, Names.material(found));
    }
  }

  /**
   * No matching sign at the other end within reach.
   *
   * @param tags the signs that would end the structure
   * @param maxLength the longest the structure may be
   */
  record NoFarEnd(List<String> tags, int maxLength) implements StructureProblem {
    public NoFarEnd {
      tags = List.copyOf(tags);
    }

    @Override
    public String message() {
      return MechanicsCopy.structureNoFarEnd(
          String.join(MechanicsCopy.structureOrSeparator(), tags), maxLength);
    }
  }

  /** The two ends are next to each other, so there is nothing between them to move. */
  record TooShort() implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureTooShort();
    }
  }

  /**
   * The far end's block differs from this end's.
   *
   * @param expected this end's material
   * @param found the far end's
   */
  record EndsDiffer(String expected, String found) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureEndsDiffer(Names.material(expected), Names.material(found));
    }
  }

  /** The far end is narrower than this end. */
  record WidthsDiffer() implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureWidthsDiffer();
    }
  }

  /** No gate columns near a gate sign. */
  record NoGate(int radius) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureNoGate(radius);
    }
  }

  /**
   * Something that is not part of the structure fills a space it needs.
   *
   * @param pos where
   * @param material what is in the way
   */
  record Obstructed(Pos pos, String material) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureObstructed(Names.material(material), Names.pos(pos));
    }
  }

  /**
   * A block of the structure holds up something else (a sign, torch, lever, rail, painting...),
   * which would break off if the block moved.
   *
   * @param pos the supporting block
   */
  record Supports(Pos pos) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureSupports(Names.pos(pos));
    }
  }

  /**
   * Closing needs more blocks than the sign holds, because some were taken or the ground changed.
   *
   * @param material the structure's material
   * @param needed how many closing needs
   * @param held how many the sign holds
   */
  record NotEnoughBlocks(String material, long needed, long held) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureNotEnoughBlocks(
          Names.count(needed, material), held, Names.material(material));
    }
  }

  /**
   * The sign holds a different material from the structure's.
   *
   * @param stock what is held
   * @param material the structure's material
   */
  record WrongStock(Stock stock, String material) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureWrongStock(
          Names.count(stock.count(), stock.material().orElseThrow()), Names.material(material));
    }
  }

  /** A deposit of the wrong material. */
  record WrongMaterial(String material, String offered) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureWrongMaterial(
          Names.material(material), Names.material(offered));
    }
  }

  /** The sign cannot hold any more. */
  record StockFull() implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureStockFull();
    }
  }

  /** A structure sign holding blocks is rewritten; it must be emptied (broken) first. */
  record HoldsStock(Stock stock) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureHoldsStock(
          Names.count(stock.count(), stock.material().orElseThrow()));
    }
  }

  /** A sign with no structure bound to it: written before The Storm, or never validated. */
  record NotBound() implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureNotBound();
    }
  }

  /** A bridge or door end whose other end has not been built yet. */
  record NotLinked(String tags) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureNotLinked(tags);
    }
  }

  /** The other end's sign is gone, rewritten or linked elsewhere. */
  record PartnerMissing(Pos partner) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structurePartnerMissing(Names.pos(partner));
    }
  }

  /** The sign found at the other end was never set up, so it cannot be linked. */
  record FarNotSetUp(Pos far) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureFarNotSetUp(Names.pos(far));
    }
  }

  /** The sign found at the other end is already linked to a different, living end. */
  record FarTaken(Pos far) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureFarTaken(Names.pos(far));
    }
  }

  /** The structure no longer matches what its sign was bound to. */
  record Changed(String what) implements StructureProblem {
    @Override
    public String message() {
      return MechanicsCopy.structureChanged(what);
    }
  }
}
