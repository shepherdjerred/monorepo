package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.work.BreakTime;
import com.shepherdjerred.thestorm.sndbots.domain.work.Craft;
import com.shepherdjerred.thestorm.sndbots.domain.work.Crew;
import com.shepherdjerred.thestorm.sndbots.domain.work.Diggable;
import com.shepherdjerred.thestorm.sndbots.domain.work.Handiwork;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** The digging and building of a {@link SimBattle}'s bots, by the rules the server's follow. */
final class SimWork {

  /** The slot every tool is in: one that no weapon is. */
  static final int TOOLS = 7;

  private record Worker(Site site, Handiwork<Block> hands) {}

  private final Quarry quarry;
  private final SimCombat combat;
  private final Map<CombatantId, Worker> workers = new HashMap<>();
  private Crew crew = Crew.NOBODY;
  private long tick;

  SimWork(Quarry quarry, SimCombat combat) {
    this.quarry = quarry;
    this.combat = combat;
  }

  /** Begins a life of {@code bot}, with a new supply of blocks. */
  void begin(SimFighter bot) {
    end(bot);
    var site = new Site(bot);
    workers.put(bot.profile.id(), new Worker(site, new Handiwork<>(site)));
  }

  private void end(SimFighter bot) {
    var worker = workers.remove(bot.profile.id());
    if (worker != null) worker.hands().stop();
  }

  /** Takes in where everybody alive is at {@code tick}. */
  void look(Collection<SimFighter> fighters, long tick) {
    this.tick = tick;
    for (var bot : fighters) {
      if (!bot.body.alive) end(bot);
    }
    crew =
        new Crew(
            fighters.stream()
                .filter(bot -> bot.body.alive)
                .map(bot -> new Crew.Member(bot.profile.id(), bot.side, bot.body.pos))
                .toList());
  }

  /** Has {@code bot} do what {@code commands} ask of its hands. */
  void act(SimFighter bot, List<BodyCommand> commands) {
    var body = bot.body;
    var eye = body.pos.plus(0, CombatantView.EYE_HEIGHT, 0);
    var state = new Handiwork.Body(eye, body.health + body.absorption, body.velocity.y());
    worker(bot.profile.id()).ifPresent(worker -> worker.hands().tick(state, commands, tick));
  }

  private Optional<Worker> worker(CombatantId id) {
    return Optional.ofNullable(workers.get(id));
  }

  /** What {@code id} can dig and build now, if it is alive. */
  Optional<BlockWork> of(CombatantId id) {
    return worker(id)
        .map(worker ->
            new Craft(worker.site(), crew, worker.site().self(), worker.hands().blocks()));
  }

  private final class Site implements Handiwork.Site<Block>, Craft.Ground {

    private final SimFighter bot;
    private int weapon = -1;

    private Site(SimFighter bot) {
      this.bot = bot;
    }

    private Craft.Self self() {
      return new Craft.Self(bot.profile.id(), bot.side);
    }

    private double perTick(BlockPos cell) {
      var matter = quarry.matter(cell);
      var tools = bot.arms.tools();
      var suited = matter.suited() && tools > 1;
      return BreakTime.perTick(matter.hardness(), suited ? tools : 1, suited || !matter.stubborn());
    }

    @Override
    public int breakTicks(BlockPos cell) {
      return Diggable.breakable(quarry.blocks().shape(cell))
          ? BreakTime.ticks(perTick(cell))
          : BlockWork.UNBREAKABLE;
    }

    /** The lab has no sand. */
    @Override
    public boolean falls(BlockPos cell) {
      return false;
    }

    @Override
    public boolean yields(BlockPos cell) {
      return quarry.blocks().bounds().contains(cell) && Diggable.open(quarry.blocks().shape(cell));
    }

    @Override
    public Block at(BlockPos cell) {
      return quarry.blocks().at(cell);
    }

    @Override
    public boolean breakable(BlockPos cell) {
      return breakTicks(cell) != BlockWork.UNBREAKABLE
          && !crew.bears(cell, bot.profile.id(), bot.side);
    }

    @Override
    public double wield(BlockPos cell) {
      if (bot.body.heldSlot != TOOLS) {
        if (weapon < 0) weapon = bot.body.heldSlot;
        combat.select(bot, TOOLS, tick);
      }
      return perTick(cell);
    }

    @Override
    public void rest() {
      if (weapon >= 0 && bot.body.heldSlot == TOOLS) combat.select(bot, weapon, tick);
      weapon = -1;
    }

    /** Nobody is there to see or hear it. */
    @Override
    public void strike(BlockPos cell, boolean aloud) {}

    @Override
    public void crack(BlockPos cell, double done) {}

    @Override
    public boolean take(BlockPos cell) {
      quarry.dug(cell, bot.uuid);
      return true;
    }

    @Override
    public boolean fits(BlockPos cell) {
      return yields(cell) && !crew.fills(cell) && braced(cell);
    }

    private boolean braced(BlockPos cell) {
      return List.of(
              cell.down(),
              cell.up(),
              cell.offset(1, 0, 0),
              cell.offset(-1, 0, 0),
              cell.offset(0, 0, 1),
              cell.offset(0, 0, -1))
          .stream()
          .anyMatch(next -> quarry.blocks().shape(next).standable());
    }

    @Override
    public boolean put(BlockPos cell) {
      quarry.built(cell, bot.uuid);
      return true;
    }
  }
}
