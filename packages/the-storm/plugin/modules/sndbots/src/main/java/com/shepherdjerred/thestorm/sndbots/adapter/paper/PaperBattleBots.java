package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.sndbots.adapter.content.SndBotsConfig;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Surveyed;
import com.shepherdjerred.thestorm.sndbots.domain.personality.PersonalityCatalog;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/** {@link BattleBots} over the server: surveys its worlds and runs one battle at a time. */
public final class PaperBattleBots implements BattleBots {

  private final BattleRuntime.Parts parts;
  private final BattleField fields;
  private @Nullable BattleRuntime running;

  public PaperBattleBots(
      ModuleContext context,
      SndBotsConfig config,
      PersonalityCatalog personalities,
      Bodies bodies) {
    this.parts = new BattleRuntime.Parts(context, config, personalities, bodies);
    this.fields =
        new BattleField(context.compute(), context.scheduler().mainThread(), System::nanoTime);
  }

  private World world(UUID id) {
    var world = parts.context().plugin().getServer().getWorld(id);
    if (world == null) throw new IllegalArgumentException("no world " + id + " to fight in");
    return world;
  }

  @Override
  public CompletableFuture<Survey> survey(Field field) {
    return fields.survey(world(field.world()), field);
  }

  @Override
  public Battle open(Survey survey) {
    if (!(survey instanceof Surveyed surveyed)) {
      throw new IllegalArgumentException("this survey was not made here");
    }
    close();
    var battle = new BattleRuntime(parts, surveyed, world(surveyed.field().world()));
    running = battle;
    return battle;
  }

  /** Ends the running battle, if any. */
  public void close() {
    var current = running;
    if (current != null) {
      current.close();
      running = null;
    }
  }
}
