package com.shepherdjerred.thestorm.skygear;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.skygear.adapter.db.JooqSkygearStore;
import com.shepherdjerred.thestorm.skygear.adapter.paper.SkygearPaper;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig;
import org.jspecify.annotations.Nullable;

/** Skyglass, the movement items it buys, and the flight limits in Skylands. */
public final class SkygearModule implements StormModule {

  private @Nullable SkygearPaper paper;

  @Override
  public String id() {
    return "skygear";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("skygear.json", GearConfig.class);
    context.database().migrate(id(), getClass().getClassLoader());
    paper = SkygearPaper.install(context, config, new JooqSkygearStore(context.database()));
  }

  @Override
  public void disable() {
    if (paper != null) {
      paper.stop();
      paper = null;
    }
  }
}
