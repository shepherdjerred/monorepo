package com.shepherdjerred.thestorm.core.livemap;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import java.util.List;
import java.util.function.Supplier;

/** Publishes a module's public points on rendered, unsealed worlds. Main thread only. */
public final class LiveMapPoints {
  public record Point(String id, String world, double x, double y, double z, String label) {}

  private LiveMapPoints() {}

  public static Cancellable start(
      ModuleContext context, String id, String label, Supplier<List<Point>> source) {
    if (context.plugin().getServer().getPluginManager().getPlugin("BlueMap") == null) {
      return () -> {};
    }
    return new BlueMapPointPublisher(context, id, label, source).start();
  }
}
