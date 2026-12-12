package com.shepherdjerred.thestorm.npcs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.shepherdjerred.thestorm.npcs.app.ActionRegistry;
import com.shepherdjerred.thestorm.npcs.app.NpcRef;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.Test;

/** Shopkeeper dialogue buttons open the matching {@link ServerShops} catalog at the shopkeeper. */
final class NpcsModuleShopActionsTest {

  private record Opened(Player player, String catalog, Location at) {}

  private static final class RecordingShops implements ServerShops {
    final List<Opened> opened = new ArrayList<>();

    @Override
    public void open(Player player, String catalogId, Location shopkeeper) {
      opened.add(new Opened(player, catalogId, shopkeeper));
    }

    @Override
    public void open(Player player, String catalogId) {
      throw new AssertionError("NPC buttons must tie the shop to the shopkeeper");
    }

    @Override
    public boolean has(String catalogId) {
      return catalogIds().contains(catalogId);
    }

    @Override
    public Set<String> catalogIds() {
      return Set.of("storm-curiosities", "baker");
    }

    @Override
    public Set<String> openSeasonalCatalogIds() {
      return Set.of();
    }
  }

  @Test
  void eachCatalogGetsAButtonThatOpensItWhereTheShopkeeperStands() {
    var shops = new RecordingShops();
    var actions = new ActionRegistry();
    var stall = new Location(null, 6.5, 63, -18.5);
    NpcsModule.registerShopActions(
        shops, actions, id -> "vesper".equals(id) ? Optional.of(stall) : Optional.empty());

    assertThat(actions.ids()).containsExactlyInAnyOrder("shops.storm_curiosities", "shops.baker");

    var player = mock(Player.class);
    var vesper = new NpcRef("vesper", "Vesper", Set.of(), Optional.empty());
    actions.find("shops.storm_curiosities").orElseThrow().run(player, vesper);

    assertThat(shops.opened).containsExactly(new Opened(player, "storm-curiosities", stall));
  }

  @Test
  void aShopkeeperWhoseBodyIsGoneDoesNotOpenTheShop() {
    var shops = new RecordingShops();
    var actions = new ActionRegistry();
    NpcsModule.registerShopActions(shops, actions, id -> Optional.empty());
    var player = mock(Player.class);

    actions
        .find("shops.baker")
        .orElseThrow()
        .run(player, new NpcRef("malachi", "Malachi", Set.of(), Optional.empty()));

    assertThat(shops.opened).isEmpty();
    verify(player).sendMessage(any(Component.class));
  }
}
