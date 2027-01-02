package com.shepherdjerred.thestorm.spells;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import com.shepherdjerred.thestorm.spells.adapter.config.SpellsConfigFile;
import com.shepherdjerred.thestorm.spells.adapter.db.JooqSpellStatsRead;
import com.shepherdjerred.thestorm.spells.adapter.db.JooqSpellStore;
import com.shepherdjerred.thestorm.spells.adapter.db.ReplacedWorldSpells;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellsPaper;
import com.shepherdjerred.thestorm.spells.app.FocusReceipts;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.spells.app.SpellStatsRead;
import org.jspecify.annotations.Nullable;

/**
 * Spells: the Spellcaster track's spell items (reusable foci and single-use scrolls), gated by
 * track tier and quest learning, paid in reagents, and checked against land protection. Requires
 * {@link Protection} (the towns module); publishes {@link SpellScrolls} and {@link SpellCasts}.
 */
public final class SpellsModule implements StormModule {

  private @Nullable SpellsPaper paper;

  @Override
  public String id() {
    return "spells";
  }

  @Override
  public void enable(ModuleContext context) {
    var config =
        context
            .loadConfig(SpellsConfigFile.NAME, SpellsConfigFile.class)
            .require(SpellsConfigFile.NAME);
    context.database().migrate(id(), SpellsModule.class.getClassLoader());
    ReplacedWorldData.clear(context, id(), ReplacedWorldSpells::clear);
    var protection = context.services().require(Protection.class);
    var store = new JooqSpellStore(context.database());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(id(), store::reset);
    var casts = new SpellCasts();
    context.services().provide(FocusReceipts.class, new FocusReceipts(context.database()));
    context.services().provide(SpellCasts.class, casts);
    context.services().provide(SpellStatsRead.class, new JooqSpellStatsRead(context.database()));
    var installed =
        SpellsPaper.install(context, config, store, new SpellsPaper.Hooks(protection, casts));
    paper = installed;
    context.services().provide(SpellScrolls.class, installed.scrolls());
  }

  @Override
  public void disable() {
    var installed = paper;
    if (installed != null) {
      installed.stop();
      paper = null;
    }
  }
}
