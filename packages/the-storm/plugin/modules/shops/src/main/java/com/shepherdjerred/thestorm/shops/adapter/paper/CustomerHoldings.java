package com.shepherdjerred.thestorm.shops.adapter.paper;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.shops.app.Holdings;
import com.shepherdjerred.thestorm.shops.domain.trade.Stockpile;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;

/** Bind the entire trade to the survival inventory that initiated it, including catalog offers. */
record CustomerHoldings(Visit visit, Holdings goods) implements Holdings {
  record Visit(Player customer, SealedWorlds sealed, long revision) {
    Visit(Player player, SealedWorlds worlds) {
      this(player, worlds, worlds.sessions().revision(player.getUniqueId()));
    }

    boolean valid(Player player) {
      var id = player.getUniqueId();
      return customer.isOnline()
          && customer.getUniqueId().equals(id)
          && player.isOnline()
          && !player.isDead()
          && player.getGameMode() == GameMode.SURVIVAL
          && !sealed.isSealed(player.getWorld())
          && !sealed.sessions().occupied(id)
          && sealed.sessions().revision(id) == revision;
    }
  }

  @Override
  public Stockpile stockpile() {
    return visit.valid(visit.customer()) ? goods.stockpile() : new Stockpile(0, 0);
  }

  private void check() {
    if (!visit.valid(visit.customer())) throw new IllegalStateException("Stale shop inventory");
  }

  @Override
  public void remove(int quantity) {
    check();
    goods.remove(quantity);
  }

  @Override
  public void add(int quantity) {
    check();
    goods.add(quantity);
  }

  @Override
  public CompletableFuture<Optional<String>> addAsync(int quantity) {
    check();
    return goods.addAsync(quantity);
  }

  @Override
  public boolean canReturn(int quantity) {
    return stockpile().space() >= quantity;
  }

  @Override
  public void addOrDrop(int quantity) {
    add(quantity);
  }
}
