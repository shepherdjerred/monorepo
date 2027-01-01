package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Stream;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * Settles durable rewards with idempotent transfers or grants before handing over physical items.
 * Physical rewards go to an online player on the main thread, dropping overflow at their feet.
 */
final class RewardGiver {

  /** Optional economy ports (wallet ledger + configured currency formatter). */
  record EconomyPorts(Optional<Wallets> wallets, Optional<MoneyFormatter> money) {}

  /** The optional modules rewards are paid through. */
  record Ports(
      EconomyPorts economy,
      Optional<SpellScrolls> scrolls,
      Optional<StormShards> shards,
      Optional<TitleGrants> titles) {
    Ports(
        Optional<Wallets> wallets,
        Optional<SpellScrolls> scrolls,
        Optional<StormShards> shards,
        Optional<TitleGrants> titles) {
      this(new EconomyPorts(wallets, Optional.empty()), scrolls, shards, titles);
    }

    Optional<Wallets> wallets() {
      return economy.wallets();
    }

    Optional<MoneyFormatter> money() {
      return economy.money();
    }
  }

  private final Ports ports;
  private final Map<String, CurrencyId> eventCurrencies = new HashMap<>();

  RewardGiver(Ports ports) {
    this.ports = ports;
  }

  /** Fails at enable when content names an unknown item or a reward whose module is off. */
  void validate(SeasonalConfig config) {
    eventCurrencies.clear();
    for (var event : config.events()) {
      var currency = CurrencyId.fromKey(event.currency());
      if (!currency.seasonal()) {
        throw new IllegalStateException(
            event.id() + " currency must be a seasonal currency: " + event.currency());
      }
      eventCurrencies.put(event.id(), currency);
      for (var activity : event.activities()) {
        rewardsOf(activity).forEach(reward -> validate(event.id(), reward));
      }
    }
  }

  CurrencyId currencyFor(String eventId) {
    var currency = eventCurrencies.get(eventId);
    if (currency == null) {
      throw new IllegalStateException("no validated seasonal currency for event: " + eventId);
    }
    return currency;
  }

  Optional<MoneyFormatter> formatter() {
    return ports.money();
  }

  private static Stream<Reward> rewardsOf(Activity activity) {
    return switch (activity) {
      case Activity.Doors doors -> doors.outcomes().stream().map(outcome -> outcome.reward());
      case Activity.Hunt hunt -> hunt.tiers().stream().flatMap(tier -> tier.rewards().stream());
      case Activity.Goal goal -> goal.tiers().stream().flatMap(tier -> tier.rewards().stream());
      case Activity.Contest contest ->
          contest.prizes().stream().flatMap(prize -> prize.rewards().stream());
      case Activity.Drops drops ->
          drops.table().stream().map(drop -> new Reward.Item(drop.material(), drop.amount()));
      case Activity.XpBoost _, Activity.Content _ -> Stream.empty();
    };
  }

  void validate(String event, Reward reward) {
    switch (reward) {
      case Reward.Item(var material, var _) -> PaperNames.item(material);
      case Reward.Crystals _, Reward.Tokens _ -> {
        if (ports.wallets().isEmpty()) {
          throw new IllegalStateException(event + " pays currency but the economy module is off");
        }
      }
      case Reward.Title(var title) -> {
        var titles =
            ports
                .titles()
                .orElseThrow(() ->
                    new IllegalStateException(
                        event + " grants titles but the titles module is off"));
        if (!titles.grantable(title)) {
          throw new IllegalStateException(event + " names an unknown granted title: " + title);
        }
      }
      case Reward.SpellScroll(var spell, var _) -> {
        var scrolls =
            ports
                .scrolls()
                .orElseThrow(() ->
                    new IllegalStateException(
                        event + " gives scrolls but the spells module is off"));
        if (!scrolls.spellIds().contains(spell)) {
          throw new IllegalStateException(event + " names an unknown spell: " + spell);
        }
      }
      case Reward.SpellBook(var spell) -> {
        var spells =
            ports
                .scrolls()
                .orElseThrow(() ->
                    new IllegalStateException(
                        event + " gives spellbooks but the spells module is off"));
        if (!spells.discoverableSpellIds().contains(spell)) {
          throw new IllegalStateException(event + " names a non-discoverable spell: " + spell);
        }
      }
      case Reward.Shards _ -> {
        if (ports.shards().isEmpty()) {
          throw new IllegalStateException(event + " gives shards but the shards module is off");
        }
      }
    }
  }

  /** Records a claim's durable rewards. Safe to retry the whole claim after a partial failure. */
  CompletableFuture<Optional<EconomyError>> persist(UUID player, SeasonalStore.Claim claim) {
    var settled = CompletableFuture.completedFuture(Optional.<EconomyError>empty());
    var rewards = claim.rewards();
    for (var index = 0; index < rewards.size(); index++) {
      var rewardIndex = index;
      settled =
          settled.thenCompose(refusal ->
              refusal.isPresent()
                  ? CompletableFuture.completedFuture(refusal)
                  : persist(player, claim, rewardIndex));
    }
    return settled;
  }

  private CompletableFuture<Optional<EconomyError>> persist(
      UUID player, SeasonalStore.Claim claim, int index) {
    return switch (claim.rewards().get(index)) {
      case Reward.Crystals(var amount) -> pay(player, claim, index, Money.crystals(amount));
      case Reward.Tokens(var amount) ->
          pay(player, claim, index, Money.of(currencyFor(claim.eventId()), amount));
      case Reward.Title(var title) ->
          ports
              .titles()
              .orElseThrow()
              .grant(player, title, "seasonal " + claim.eventId() + " " + claim.year())
              .thenApply(ignored -> Optional.empty());
      case Reward.Item _, Reward.SpellScroll _, Reward.SpellBook _, Reward.Shards _ ->
          CompletableFuture.completedFuture(Optional.empty());
    };
  }

  /** Materializes every physical reward before any payments or inventory changes. Main thread. */
  List<ItemStack> prepare(SeasonalStore.Claim claim) {
    var items = new ArrayList<ItemStack>();
    for (var reward : claim.rewards()) {
      switch (reward) {
        case Reward.Item(var material, var amount) ->
            items.add(new ItemStack(PaperNames.item(material), amount));
        case Reward.SpellScroll(var spell, var amount) ->
            items.add(ports.scrolls().orElseThrow().scroll(spell, amount).orElseThrow());
        case Reward.SpellBook(var spell) ->
            items.add(ports.scrolls().orElseThrow().book(spell, 1).orElseThrow());
        case Reward.Shards(var amount) -> items.add(ports.shards().orElseThrow().create(amount));
        case Reward.Crystals _, Reward.Tokens _, Reward.Title _ -> {}
      }
    }
    return List.copyOf(items);
  }

  /** Gives the prepared items after all keyed crystal transfers have completed. Main thread. */
  boolean give(Player player, List<ItemStack> items) {
    var inventory = player.getInventory();
    var contents =
        java.util.Arrays.stream(inventory.getStorageContents())
            .map(stack -> stack == null ? ItemStack.empty() : stack.clone())
            .toArray(ItemStack[]::new);
    for (var item : items) {
      if (!insert(contents, item)) return false;
    }
    inventory.setStorageContents(contents);
    return true;
  }

  private static boolean insert(ItemStack[] contents, ItemStack item) {
    var left = item.getAmount();
    for (int i = 0; i < contents.length && left > 0; i++) {
      var current = contents[i];
      if (current.isSimilar(item)) {
        int added =
            Math.clamp(left, 0, Math.max(0, current.getMaxStackSize() - current.getAmount()));
        contents[i] = current.asQuantity(current.getAmount() + added);
        left -= added;
      }
    }
    for (int i = 0; i < contents.length && left > 0; i++) {
      if (contents[i].isEmpty()) {
        int added = Math.min(left, item.getMaxStackSize());
        contents[i] = item.asQuantity(added);
        left -= added;
      }
    }
    return left == 0;
  }

  private CompletableFuture<Optional<EconomyError>> pay(
      UUID player, SeasonalStore.Claim claim, int index, Money amount) {
    var key =
        UUID.nameUUIDFromBytes(
            ("seasonal:"
                    + claim.eventId()
                    + ":"
                    + claim.year()
                    + ":"
                    + player
                    + ":"
                    + claim.rewardKey()
                    + ":"
                    + index)
                .getBytes(StandardCharsets.UTF_8));
    return ports
        .wallets()
        .orElseThrow()
        .transferOnce(
            new KeyedTransfer(
                key,
                new AccountId.Server(),
                new AccountId.Player(player),
                amount,
                "seasonal " + claim.eventId() + " " + claim.rewardKey()))
        .thenApply(result ->
            switch (result) {
              case Result.Ok<Receipt, EconomyError> _ -> Optional.<EconomyError>empty();
              case Result.Err<Receipt, EconomyError>(var error) -> Optional.of(error);
            });
  }

  /** Bukkit lookups for content names, failing loudly on a name the server does not know. */
  static final class PaperNames {
    private PaperNames() {}

    static Material item(String name) {
      var material = Material.getMaterial(name);
      if (material == null || !material.isItem() || material == Material.AIR) {
        throw new IllegalArgumentException("invalid seasonal item: " + name);
      }
      return material;
    }
  }
}
