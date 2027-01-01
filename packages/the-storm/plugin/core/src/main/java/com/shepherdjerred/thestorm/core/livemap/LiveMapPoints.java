package com.shepherdjerred.thestorm.core.livemap;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;

/** Publishes a module's public points on rendered, unsealed worlds. Main thread only. */
public final class LiveMapPoints {
  public record Point(String id, String world, double x, double y, double z, String label) {}

  /** One marker set. */
  public record Layer(String id, String label, boolean hidden) {
    public static Layer current(String id, String label) {
      return new Layer(id, label, false);
    }

    /** The set for {@code kind}'s places from before the current world. */
    public static Layer old(String kind, String label) {
      return new Layer(OldPlaces.PREFIX + kind, label, OldPlaces.hiddenByDefault());
    }
  }

  /** The points of a current set and of the old set beside it. */
  public record Places(List<Point> current, List<Point> old) {
    public Places {
      current = List.copyOf(current);
      old = List.copyOf(old);
    }

    /** Puts each item that has a point in exactly one of the two sets. */
    public static <T> Places split(
        Collection<T> items, Predicate<T> isOld, Function<T, Optional<Point>> toPoint) {
      var current = new ArrayList<Point>();
      var old = new ArrayList<Point>();
      for (var item : items) {
        toPoint.apply(item).ifPresent(point -> (isOld.test(item) ? old : current).add(point));
      }
      return new Places(current, old);
    }
  }

  private LiveMapPoints() {}

  public static Cancellable start(
      ModuleContext context, String id, String label, Supplier<List<Point>> source) {
    return publish(
        context, List.of(Layer.current(id, label)), () -> List.of(List.copyOf(source.get())));
  }

  /** Publishes two sets from one read of {@code source}. */
  public static Cancellable start(
      ModuleContext context, Layer current, Layer old, Supplier<Places> source) {
    return publish(
        context,
        List.of(current, old),
        () -> {
          var places = source.get();
          return List.of(places.current(), places.old());
        });
  }

  private static Cancellable publish(
      ModuleContext context, List<Layer> layers, Supplier<List<List<Point>>> source) {
    if (context.plugin().getServer().getPluginManager().getPlugin("BlueMap") == null) {
      return () -> {};
    }
    return new BlueMapPointPublisher(context, layers, source).start();
  }
}
