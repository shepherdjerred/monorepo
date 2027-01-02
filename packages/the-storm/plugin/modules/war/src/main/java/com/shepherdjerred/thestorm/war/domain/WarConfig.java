package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayList;
import java.util.List;

/**
 * {@code war.yml}.
 *
 * @param rules how a war is won
 * @param arms what blasts, turrets and creatures do
 * @param demo the ground demo wars are fought on
 * @param physics how that ground behaves
 */
public record WarConfig(Rules rules, Arms arms, Demo demo, Physics physics) {

  /**
   * How a battlefield behaves. Water, lava, sand and gravel always move as they do anywhere.
   *
   * @param fireSpreads whether fire spreads and burns blocks away
   * @param spill how many chunks beyond where automatons may walk water may run; it stops there,
   *     because nothing further out is put back afterwards
   */
  public record Physics(boolean fireSpreads, int spill) {

    public Physics {
      if (spill < 0) throw new IllegalArgumentException("invalid war physics");
    }
  }

  /**
   * The unusual weapons. Blast powers are on the scale where TNT is 4.
   *
   * @param explosives what blows up
   * @param turret what a turret does
   * @param beasts the creatures each side has
   */
  public record Arms(Explosives explosives, Turret turret, Beasts beasts) {}

  /**
   * What blows up.
   *
   * @param bombBow what bomb arrows do
   * @param satchel what a thrown satchel and a sapper's charge do
   * @param tnt what either costs a player
   */
  public record Explosives(BombBow bombBow, Satchel satchel, Tnt tnt) {}

  /**
   * Bomb arrows.
   *
   * @param seconds how long a player's bow takes to be ready again
   * @param automatonEvery one arrow in this many from an automaton is a bomb of the least potency
   * @param potencies what each potency does, the least first
   */
  public record BombBow(double seconds, int automatonEvery, List<Potency> potencies) {

    public BombBow {
      potencies = List.copyOf(potencies);
      if (seconds < 0 || automatonEvery < 1 || potencies.isEmpty()) {
        throw new IllegalArgumentException("invalid bomb bow");
      }
      if (potencies.getFirst().harm() != 1) {
        throw new IllegalArgumentException("the least potency's harm is what 1 means");
      }
    }

    /**
     * What to multiply the server's own blast damage by at {@code level}, from 0. The server hurts
     * fighters in proportion to a blast's power; here power is for reach and for breaking blocks.
     */
    public double harm(int level) {
      var potency = potencies.get(level);
      return potencies.getFirst().power() / potency.power() * potency.harm();
    }
  }

  /**
   * How strong a bomb arrow is.
   *
   * @param times what players call it: 3 for 3x
   * @param power how far it reaches and how tough a block it breaks
   * @param harm how much it hurts fighters, against the least potency's 1
   */
  public record Potency(int times, double power, double harm) {

    public Potency {
      if (times < 1 || power <= 0 || harm <= 0)
        throw new IllegalArgumentException("invalid potency");
    }
  }

  /**
   * A charge, thrown by a player or carried by a sapper.
   *
   * @param seconds how long until a player can throw another
   * @param power how hard it blasts
   * @param fuseSeconds how long it burns first
   */
  public record Satchel(double seconds, double power, double fuseSeconds) {

    public Satchel {
      if (seconds < 0 || power <= 0 || fuseSeconds <= 0)
        throw new IllegalArgumentException("invalid satchel");
    }
  }

  /**
   * A turret.
   *
   * @param range how far it shoots, in blocks
   * @param everySeconds how long between shots
   * @param shots how many it has
   * @param fielded how many there are
   */
  public record Turret(double range, double everySeconds, int shots, Fielded fielded) {

    public Turret {
      if (range <= 0 || everySeconds <= 0 || shots < 1) {
        throw new IllegalArgumentException("invalid turret");
      }
    }
  }

  /**
   * How many turrets there are.
   *
   * @param perSide how many a side may have; another replaces its oldest
   * @param defenders how many defenders start with
   */
  public record Fielded(int perSide, int defenders) {

    public Fielded {
      if (perSide < 1 || defenders < 0 || defenders > perSide) {
        throw new IllegalArgumentException("invalid turret numbers");
      }
    }
  }

  /**
   * How many creatures fight for a side.
   *
   * @param sent how many an army keeps in the field by itself
   * @param everySeconds how long until it sends the next
   * @param most the most a side may have, its players' included
   */
  public record Beasts(Pack sent, double everySeconds, Pack most) {

    public Beasts {
      if (everySeconds <= 0 || most.golems() < sent.golems() || most.wolves() < sent.wolves()) {
        throw new IllegalArgumentException("invalid war beasts");
      }
    }
  }

  /** A number of each creature. */
  public record Pack(int golems, int wolves) {

    public Pack {
      if (golems < 0 || wolves < 0) throw new IllegalArgumentException("invalid war pack");
    }
  }

  /**
   * How a war is fought and won.
   *
   * @param capture what taking ground takes
   * @param length how long a war lasts
   * @param joining how fighters come back to it
   * @param automatons what an army's automatons are
   */
  public record Rules(Capture capture, Length length, Joining joining, Automatons automatons) {}

  /**
   * What taking ground takes.
   *
   * @param seconds how long a side must outnumber the other to take a chunk
   * @param winShare the share of chunks attackers must exceed, 0 to 1
   */
  public record Capture(double seconds, double winShare) {

    public Capture {
      if (seconds <= 0 || winShare <= 0 || winShare >= 1) {
        throw new IllegalArgumentException("invalid capture rules");
      }
    }
  }

  /**
   * How long a war lasts.
   *
   * @param baseMinutes its length before its armies are counted
   * @param automatonsPerMinute how many automatons a side add another minute
   */
  public record Length(double baseMinutes, int automatonsPerMinute) {

    public Length {
      if (baseMinutes <= 0 || automatonsPerMinute < 1) {
        throw new IllegalArgumentException("invalid war length");
      }
    }

    public double seconds(int armySize) {
      return 60 * (baseMinutes + (double) armySize / automatonsPerMinute);
    }
  }

  /**
   * How fighters come back to a war.
   *
   * @param respawnSeconds how long a fallen player waits
   * @param attackers how many chunks behind their front attackers' reinforcements join
   * @param defenders how many behind theirs defenders' do
   */
  public record Joining(int respawnSeconds, int attackers, int defenders) {

    public Joining {
      if (respawnSeconds < 1 || attackers < 1 || defenders < 1) {
        throw new IllegalArgumentException("invalid reinforcement rules");
      }
    }

    public int depth(Side side) {
      return side == Side.ATTACKERS ? attackers : defenders;
    }
  }

  /**
   * What an army's automatons are.
   *
   * @param skill how well they fight, 0 to 1
   * @param trades what some of them do besides fight
   * @param squads how they fight together
   */
  public record Automatons(double skill, Trades trades, Squads squads) {

    public Automatons {
      if (skill < 0 || skill > 1) throw new IllegalArgumentException("invalid automaton skill");
    }

    /** Whether body {@code number} of an army is an archer's. */
    public boolean archer(int number) {
      return number % trades.archerEvery() == trades.archerEvery() - 1;
    }

    /** Whether the army's {@code number}th automaton, an {@code archer} or not, is a sapper. */
    public boolean sapper(int number, boolean archer) {
      return !archer && number % trades.sapperEvery() == trades.sapperEvery() / 2;
    }

    /** Whether the army's {@code number}th automaton is an engineer; no sapper is one. */
    public boolean engineer(int number, boolean archer) {
      return !sapper(number, archer)
          && number % trades.engineerEvery() == trades.engineerEvery() / 2;
    }
  }

  /**
   * How common each trade is.
   *
   * @param archerEvery one in this many carries a bow
   * @param sapperEvery one in this many is a sapper
   * @param engineerEvery one in this many is an engineer
   */
  public record Trades(int archerEvery, int sapperEvery, int engineerEvery) {

    public Trades {
      if (archerEvery < 2 || sapperEvery < 2 || engineerEvery < 2) {
        throw new IllegalArgumentException("invalid automaton trades");
      }
    }
  }

  /**
   * How automatons fight together.
   *
   * @param size how many make a squad
   * @param gatherSeconds how long a squad waits for its last few before it goes in without them
   * @param haltBelow the share of a squad below which it stops advancing, 0 to 1
   * @param retreatBelow the share below which it pulls back
   */
  public record Squads(int size, double gatherSeconds, double haltBelow, double retreatBelow) {

    public Squads {
      if (size < 2
          || gatherSeconds < 0
          || retreatBelow <= 0
          || haltBelow < retreatBelow
          || haltBelow > 1) {
        throw new IllegalArgumentException("invalid squad rules");
      }
    }
  }

  /** A block position. */
  public record Block(int x, int y, int z) {}

  /**
   * A rectangle of chunks.
   *
   * @param from its lowest chunk
   * @param to its highest chunk, inclusive
   */
  public record Area(Tile from, Tile to) {

    public Area {
      if (to.x() < from.x() || to.z() < from.z()) {
        throw new IllegalArgumentException("an area needs its corners in order");
      }
    }

    public boolean contains(Tile tile) {
      return tile.x() >= from.x()
          && tile.x() <= to.x()
          && tile.z() >= from.z()
          && tile.z() <= to.z();
    }

    /** Every chunk in it. */
    public List<Tile> tiles() {
      var tiles = new ArrayList<Tile>();
      for (var x = from.x(); x <= to.x(); x++) {
        for (var z = from.z(); z <= to.z(); z++) tiles.add(new Tile(x, z));
      }
      return tiles;
    }

    /** This area and {@code chunks} more on every side. */
    public Area grown(int chunks) {
      return new Area(
          new Tile(from.x() - chunks, from.z() - chunks),
          new Tile(to.x() + chunks, to.z() + chunks));
    }
  }

  /**
   * The town demo wars are fought over.
   *
   * @param town which town it is
   * @param ground the chunks fought over
   * @param walk where automatons may walk
   * @param bases where the sides start
   */
  public record Demo(Town town, Ground ground, Walk walk, Bases bases) {

    /** Every chunk automatons may walk in. */
    public Area field() {
      return ground.whole().grown(walk.margin());
    }

    /** The chunks armies of {@code size} fight over and may walk in around them. */
    public Area field(int size) {
      return ground.of(size).grown(walk.margin());
    }
  }

  /**
   * A town.
   *
   * @param world its world's name
   * @param name its name, as players read it
   */
  public record Town(String world, String name) {}

  /**
   * The chunks fought over.
   *
   * @param whole the battlefield of a big war
   * @param centre the battlefield of a small one
   * @param wholeFrom the army size from which a war is big
   */
  public record Ground(Area whole, Area centre, int wholeFrom) {

    public Ground {
      if (wholeFrom < 1) throw new IllegalArgumentException("invalid demo battlefield");
    }

    /** The ground armies of {@code size} fight over. */
    public Area of(int size) {
      return size >= wholeFrom ? whole : centre;
    }
  }

  /**
   * Where automatons may walk.
   *
   * @param margin how many chunks beyond the whole battlefield
   * @param minY the lowest block they may walk over
   * @param maxY the highest block they may walk through
   */
  public record Walk(int margin, int minY, int maxY) {

    public Walk {
      if (margin < 0 || maxY <= minY) throw new IllegalArgumentException("invalid demo walk");
    }
  }

  /**
   * Where the sides start.
   *
   * @param attackers where attackers arrive, west of the battlefield
   * @param defenders where defenders start
   */
  public record Bases(Block attackers, Block defenders) {

    public Block of(Side side) {
      return side == Side.ATTACKERS ? attackers : defenders;
    }
  }
}
