package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Extent;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Weight;
import java.util.List;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.FallingBlock;
import org.bukkit.entity.Zombie;
import org.mockbukkit.mockbukkit.entity.ArrowMock;
import org.mockbukkit.mockbukkit.entity.CreeperMock;
import org.mockbukkit.mockbukkit.entity.FallingBlockMock;
import org.mockbukkit.mockbukkit.entity.ZombieMock;

/**
 * {@link AegisServer} with a landmark, Thunderhead Spire, just east of Aegis. With its margin it
 * covers x 197..228, y 52..98, z 157..188, so it reaches into chunk (12, 10), which Aegis borders.
 * A hermit's hut, a small find, stands at x 400.
 */
abstract class PlaceServer extends AegisServer {

  /** A column in the middle of the landmark. */
  static final int SPIRE_X = 210;

  /** The first protected column, all margin. */
  static final int SPIRE_EDGE = 197;

  static final int HUT_X = 405;

  @Override
  TownsTestPlugin load() {
    TownsTestPlugin.places =
        new SkylandsPlaces(
            List.of(
                new Place(
                    "storm-spire-1",
                    "Thunderhead Spire",
                    "Storm Spire",
                    new Extent(
                        Weight.LANDMARK,
                        List.of(new Area(new Corner(205, 60, 165), new Corner(220, 90, 180))))),
                new Place(
                    "hermit-hut-1",
                    "Hermit's Hut",
                    "",
                    new Extent(
                        Weight.FIND,
                        List.of(new Area(new Corner(400, 60, 160), new Corner(410, 70, 170)))))),
            List.of());
    return super.load();
  }

  /** The block at column {@code x}, set to {@code type}. */
  Block typed(int x, Material type) {
    var block = block(x, Y, Z);
    block.setType(type);
    return block;
  }

  /** A zombie that remembers where it spawned, which MockBukkit's own do not. */
  Zombie zombie(int x) {
    var zombie =
        new ZombieMock(server, UUID.randomUUID()) {
          @Override
          public Location getOrigin() {
            return spot(x);
          }
        };
    zombie.setLocation(spot(x));
    return zombie;
  }

  /** As {@link #zombie}, for the creature that explodes. */
  Creeper creeper(int x) {
    var creeper =
        new CreeperMock(server, UUID.randomUUID()) {
          @Override
          public Location getOrigin() {
            return spot(x);
          }
        };
    creeper.setLocation(spot(x));
    return creeper;
  }

  /** As {@link #zombie}, for sand that fell from column {@code x}. */
  FallingBlock sand(int x) {
    var sand =
        new FallingBlockMock(server, UUID.randomUUID()) {
          @Override
          public Location getOrigin() {
            return spot(x);
          }
        };
    sand.setLocation(spot(x));
    return sand;
  }

  /** As {@link #zombie}, for an arrow shot from column {@code x}. */
  Arrow arrow(int x) {
    var arrow =
        new ArrowMock(server, UUID.randomUUID()) {
          @Override
          public Location getOrigin() {
            return spot(x);
          }
        };
    arrow.setLocation(spot(x));
    return arrow;
  }

  Location spot(int x) {
    return new Location(world, x + 0.5, Y, Z + 0.5);
  }
}
