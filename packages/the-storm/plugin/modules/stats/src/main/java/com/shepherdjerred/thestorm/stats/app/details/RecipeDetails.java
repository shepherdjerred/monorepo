package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** What items are made from, for pricing an item nobody trades. */
public final class RecipeDetails {
  private static final Duration PERIOD = Duration.ofHours(1);

  private final CompletableFuture<List<DetailsWire.ItemRecipe>> recipes;
  private final Supplier<CompletableFuture<Boolean>> supported;

  /**
   * {@code recipes} are read once as the server starts, so a change made while it runs waits for a
   * restart. The hourly check only matters until storm-stats has taken them.
   */
  public RecipeDetails(
      CompletableFuture<List<DetailsWire.ItemRecipe>> recipes,
      Supplier<CompletableFuture<Boolean>> supported) {
    this.recipes = recipes;
    this.supported = supported;
  }

  public List<DetailStream<?>> streams() {
    return List.of(DetailStream.whole(DetailsWire.ITEM_RECIPES, PERIOD, this::read));
  }

  private CompletableFuture<List<Row<DetailsWire.ItemRecipes>>> read() {
    return supported
        .get()
        .thenCompose(accepted ->
            accepted ? recipes.thenApply(RecipeDetails::rows) : DetailStream.notCollected());
  }

  /** A set replaces the last one, so an empty one must not be sent. */
  private static List<Row<DetailsWire.ItemRecipes>> rows(List<DetailsWire.ItemRecipe> found) {
    return found.isEmpty()
        ? List.of()
        : List.of(new Row<>("recipes", new DetailsWire.ItemRecipes(found)));
  }
}
