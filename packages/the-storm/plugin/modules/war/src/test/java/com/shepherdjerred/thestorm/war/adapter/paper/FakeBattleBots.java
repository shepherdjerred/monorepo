package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import org.bukkit.Location;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** Automatons that never fight, and are at once wherever they are ordered. */
final class FakeBattleBots implements BattleBots {

  /** A field with one place to stand in the middle of every chunk. */
  private record Flat(Field field, int y) implements Survey {
    @Override
    public Map<Cell, List<Spot>> posts() {
      var posts = new HashMap<Cell, List<Spot>>();
      for (var x = field.extent().min().x(); x <= field.extent().max().x(); x++) {
        for (var z = field.extent().min().z(); z <= field.extent().max().z(); z++) {
          posts.put(new Cell(x, z), List.of(middle(new Cell(x, z), y)));
        }
      }
      return posts;
    }

    @Override
    public double walk(Cell from, Cell to) {
      return 16.0 * (Math.abs(from.x() - to.x()) + Math.abs(from.z() - to.z()));
    }

    @Override
    public Duration took() {
      return Duration.ZERO;
    }

    @Override
    public int walkable() {
      return posts().size();
    }
  }

  private static Spot middle(Cell cell, int y) {
    return new Spot(cell.x() * 16 + 8.5, y, cell.z() * 16 + 8.5);
  }

  private final ServerMock server;
  private final WorldMock world;
  private final int y;
  final Map<UUID, String> sides = new HashMap<>();
  final Set<UUID> living = new HashSet<>();
  final List<Spot> changed = new ArrayList<>();
  int opened;
  int closed;
  boolean stuck;
  boolean lost;

  /** What goes wrong when somebody is given orders, if anything does. */
  Optional<Supplier<RuntimeException>> failure = Optional.empty();

  FakeBattleBots(ServerMock server, WorldMock world, int y) {
    this.server = server;
    this.world = world;
    this.y = y;
  }

  /** Strikes down everybody {@code side} has in the field. */
  void fell(String side) {
    living.removeIf(id -> side.equals(sides.get(id)));
  }

  @Override
  public CompletableFuture<Survey> survey(Field field) {
    return CompletableFuture.completedFuture(new Flat(field, y));
  }

  @Override
  public Battle open(Survey survey) {
    opened++;
    return new Peaceful();
  }

  private final class Peaceful implements Battle {
    @Override
    public Soldier enlist(Recruit recruit) {
      var body = server.addPlayer();
      sides.put(body.getUniqueId(), recruit.side());
      return new Soldier(body.getUniqueId(), body.getName(), new Hands(0, Optional.empty()));
    }

    @Override
    public void spawn(UUID id, Spot at) {
      living.add(id);
      put(id, at);
    }

    private void put(UUID id, Spot at) {
      var body = server.getPlayer(id);
      if (body == null) throw new IllegalStateException("nobody is " + id);
      body.teleport(new Location(world, at.x(), at.y(), at.z()));
    }

    @Override
    public boolean alive(UUID id) {
      if (lost) throw new IllegalStateException("the battlefield cannot be read");
      return living.contains(id);
    }

    @Override
    public void orders(String side, List<Order> orders) {
      failure.ifPresent(thrown -> {
        throw thrown.get();
      });
      var next = 0;
      for (var id : living) {
        if (!side.equals(sides.get(id))) continue;
        put(id, middle(orders.get(next % orders.size()).cell(), y));
        next++;
      }
    }

    @Override
    public void join(UUID human, String side) {}

    @Override
    public void leave(UUID human) {}

    @Override
    public void unleash(UUID entity, Beast beast, String side) {}

    @Override
    public void avoid(List<Danger> dangers) {}

    @Override
    public void changed(Spot at) {
      changed.add(at);
    }

    @Override
    public Vitals vitals() {
      return new Vitals(0, 0, 0, 0);
    }

    @Override
    public void close() {
      if (stuck) throw new IllegalStateException("the bots will not go");
      closed++;
      living.clear();
      sides.clear();
    }
  }
}
