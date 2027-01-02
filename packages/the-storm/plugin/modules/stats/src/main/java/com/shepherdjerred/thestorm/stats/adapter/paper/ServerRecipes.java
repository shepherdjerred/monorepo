package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.bukkit.Server;
import org.bukkit.inventory.FurnaceRecipe;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.Recipe;
import org.bukkit.inventory.RecipeChoice;
import org.bukkit.inventory.ShapedRecipe;
import org.bukkit.inventory.ShapelessRecipe;
import org.bukkit.inventory.SmithingTransformRecipe;
import org.bukkit.inventory.StonecuttingRecipe;

/**
 * What plain items are made from: crafting, furnaces, stonecutters and smithing upgrades. Blast
 * furnaces, smokers and campfires repeat furnace recipes. Brewing, trims, dyes and other recipes
 * whose result depends on what goes in are left out, as is any recipe that makes or needs an item
 * with a name, enchantment or other data.
 */
public final class ServerRecipes {
  private ServerRecipes() {}

  /** Call on the main thread: plugins and data packs change recipes there. */
  public static List<DetailsWire.ItemRecipe> read(Server server) {
    var recipes = new LinkedHashSet<DetailsWire.ItemRecipe>();
    server.recipeIterator().forEachRemaining(recipe -> convert(recipe).ifPresent(recipes::add));
    return List.copyOf(recipes);
  }

  private static Optional<DetailsWire.ItemRecipe> convert(Recipe recipe) {
    var result = recipe.getResult();
    var slots = slots(recipe);
    if (slots.isEmpty() || !isPlain(result)) {
      return Optional.empty();
    }
    var needs = new LinkedHashMap<List<String>, Integer>();
    for (var slot : slots) {
      var anyOf = plainItems(slot);
      if (anyOf.isEmpty()) {
        return Optional.empty();
      }
      needs.merge(anyOf, 1, Integer::sum);
    }
    return Optional.of(
        new DetailsWire.ItemRecipe(
            id(result),
            result.getAmount(),
            recipe instanceof FurnaceRecipe,
            needs.entrySet().stream()
                .map(slot -> new DetailsWire.RecipeIngredient(slot.getKey(), slot.getValue()))
                .toList()));
  }

  /** What each filled slot takes, or nothing for a kind of recipe that is left out. */
  private static List<RecipeChoice> slots(Recipe recipe) {
    return switch (recipe) {
      case ShapedRecipe shaped -> shapedSlots(shaped);
      case ShapelessRecipe shapeless -> shapeless.getChoiceList();
      case FurnaceRecipe furnace -> List.of(furnace.getInputChoice());
      case StonecuttingRecipe stonecutting -> List.of(stonecutting.getInputChoice());
      case SmithingTransformRecipe smithing ->
          List.of(smithing.getTemplate(), smithing.getBase(), smithing.getAddition());
      default -> List.of();
    };
  }

  private static List<RecipeChoice> shapedSlots(ShapedRecipe recipe) {
    Map<Character, RecipeChoice> choices = recipe.getChoiceMap();
    return String.join("", recipe.getShape())
        .chars()
        .mapToObj(slot -> Optional.ofNullable(choices.get((char) slot)))
        .flatMap(Optional::stream)
        .toList();
  }

  /** Empty when the slot wants an item with data, which has no price of its own. */
  private static List<String> plainItems(RecipeChoice choice) {
    return switch (choice) {
      case RecipeChoice.MaterialChoice materials ->
          materials.getChoices().stream().map(material -> material.getKey().getKey()).toList();
      case RecipeChoice.ItemTypeChoice types ->
          types.itemTypes().values().stream().map(type -> type.key().value()).toList();
      case RecipeChoice.ExactChoice exact
          when exact.getChoices().stream().allMatch(ServerRecipes::isPlain) ->
          exact.getChoices().stream().map(ServerRecipes::id).toList();
      default -> List.of();
    };
  }

  /** Whether the item is what its type gives, with no name, enchantment or other data. */
  private static boolean isPlain(ItemStack item) {
    return !item.isEmpty() && item.isSimilar(ItemStack.of(item.getType()));
  }

  private static String id(ItemStack item) {
    return item.getType().getKey().getKey();
  }
}
