package com.shepherdjerred.thestorm.stats.app.details;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

final class RecipeDetailsTest {
  private static final List<DetailsWire.ItemRecipe> RECIPES =
      List.of(
          new DetailsWire.ItemRecipe(
              "glass", 1, true, List.of(new DetailsWire.RecipeIngredient(List.of("sand"), 1))));

  /** An older storm-stats would refuse the event. */
  @Test
  void recipesAreOneSetSentOnceStatsTakesThem() {
    assertThat(read(RECIPES, false)).isEmpty();
    assertThat(read(RECIPES, true))
        .singleElement()
        .satisfies(row -> assertThat(row.value()).isEqualTo(new DetailsWire.ItemRecipes(RECIPES)));
  }

  /** An empty set would erase what Stats has. */
  @Test
  void anEmptySetIsNotSent() {
    assertThat(read(List.of(), true)).isEmpty();
  }

  private static List<? extends DetailStream.Row<?>> read(
      List<DetailsWire.ItemRecipe> recipes, boolean supported) {
    var details =
        new RecipeDetails(
            CompletableFuture.completedFuture(recipes),
            () -> CompletableFuture.completedFuture(supported));
    return details.streams().getFirst().read().get().join();
  }
}
