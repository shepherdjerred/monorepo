package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import java.util.Arrays;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.inventory.BlastingRecipe;
import org.bukkit.inventory.FurnaceRecipe;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.Recipe;
import org.bukkit.inventory.RecipeChoice;
import org.bukkit.inventory.ShapedRecipe;
import org.bukkit.inventory.ShapelessRecipe;
import org.bukkit.inventory.SmithingTransformRecipe;
import org.bukkit.inventory.StonecuttingRecipe;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class ServerRecipesTest {
  private static final NamespacedKey KEY = NamespacedKey.minecraft("example");

  @BeforeEach
  void setUp() {
    MockBukkit.mock();
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void slotsThatTakeTheSameItemsAreAddedUp() {
    var pickaxe =
        new ShapedRecipe(KEY, new ItemStack(Material.IRON_PICKAXE))
            .shape("XXX", " # ", " # ")
            .setIngredient('X', Material.IRON_INGOT)
            .setIngredient('#', Material.STICK);
    var torch =
        new ShapelessRecipe(KEY, new ItemStack(Material.TORCH, 4))
            .addIngredient(new RecipeChoice.MaterialChoice(Material.COAL, Material.CHARCOAL))
            .addIngredient(Material.STICK);

    assertThat(read(pickaxe, torch))
        .containsExactly(
            new DetailsWire.ItemRecipe(
                "iron_pickaxe", 1, false, List.of(needs(3, "iron_ingot"), needs(2, "stick"))),
            new DetailsWire.ItemRecipe(
                "torch", 4, false, List.of(needs(1, "coal", "charcoal"), needs(1, "stick"))));
  }

  @Test
  void furnacesStonecuttersAndSmithingCount() {
    var glass = new ItemStack(Material.GLASS);
    var template = new RecipeChoice.MaterialChoice(Material.NETHERITE_UPGRADE_SMITHING_TEMPLATE);
    var upgrade =
        new SmithingTransformRecipe(
            KEY,
            new ItemStack(Material.NETHERITE_HOE),
            template,
            new RecipeChoice.MaterialChoice(Material.DIAMOND_HOE),
            new RecipeChoice.MaterialChoice(Material.NETHERITE_INGOT));

    assertThat(
            read(
                new FurnaceRecipe(KEY, glass, Material.SAND, 0, 200),
                new FurnaceRecipe(KEY, glass, Material.SAND, 0, 200),
                new BlastingRecipe(KEY, glass, Material.SAND, 0, 100),
                new StonecuttingRecipe(KEY, new ItemStack(Material.STONE_SLAB, 2), Material.STONE),
                upgrade))
        .containsExactly(
            new DetailsWire.ItemRecipe("glass", 1, true, List.of(needs(1, "sand"))),
            new DetailsWire.ItemRecipe("stone_slab", 2, false, List.of(needs(1, "stone"))),
            new DetailsWire.ItemRecipe(
                "netherite_hoe",
                1,
                false,
                List.of(
                    needs(1, "netherite_upgrade_smithing_template"),
                    needs(1, "diamond_hoe"),
                    needs(1, "netherite_ingot"))));
  }

  @Test
  void recipesWithNamedItemsAreLeftOut() {
    var named = new ItemStack(Material.STICK);
    named.editMeta(meta -> meta.customName(Component.text("Example")));

    assertThat(
            read(
                new ShapelessRecipe(KEY, named).addIngredient(Material.OAK_PLANKS),
                new ShapelessRecipe(KEY, new ItemStack(Material.TORCH))
                    .addIngredient(RecipeChoice.exactChoice(named))))
        .isEmpty();
  }

  /** Paper reports a smithing slot that takes nothing as an empty choice, never null. */
  @Test
  void onlyASmithingRecipeWithAnEmptySlotIsLeftOut() {
    var ingot = new RecipeChoice.MaterialChoice(Material.NETHERITE_INGOT);
    var noTemplate =
        new SmithingTransformRecipe(
            KEY, new ItemStack(Material.NETHERITE_HOE), RecipeChoice.empty(), ingot, ingot);

    assertThat(
            read(
                noTemplate,
                new FurnaceRecipe(KEY, new ItemStack(Material.GLASS), Material.SAND, 0, 200)))
        .containsExactly(new DetailsWire.ItemRecipe("glass", 1, true, List.of(needs(1, "sand"))));
  }

  private static DetailsWire.RecipeIngredient needs(int needs, String... anyOf) {
    return new DetailsWire.RecipeIngredient(List.of(anyOf), needs);
  }

  private static List<DetailsWire.ItemRecipe> read(Recipe... recipes) {
    var server = mock(Server.class);
    when(server.recipeIterator()).thenReturn(Arrays.asList(recipes).iterator());
    return ServerRecipes.read(server);
  }
}
