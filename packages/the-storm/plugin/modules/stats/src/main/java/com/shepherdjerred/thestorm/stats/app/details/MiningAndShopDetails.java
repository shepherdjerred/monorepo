package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.reset.app.PendingResets;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import com.shepherdjerred.thestorm.stats.app.VanillaPlayerData;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Pages;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream.Row;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** Ores and blocks mined by type, and what chest shops ask for. */
public final class MiningAndShopDetails {
  private static final Duration MINING_PERIOD = Duration.ofHours(6);
  private static final Duration SHOP_PERIOD = Duration.ofHours(1);

  /** The owner name Stats shows for the server's own shops. */
  private static final String SERVER = "Server";

  private final Sources sources;

  /**
   * What the two streams read.
   *
   * @param saved the saved vanilla statistics
   * @param resets which players have an unfinished {@code /reset}
   * @param shops the shop listings
   * @param playerNames the name of every player Stats may show
   */
  public record Sources(
      VanillaPlayerData saved,
      Optional<PendingResets> resets,
      Optional<ShopStatsRead> shops,
      Supplier<CompletableFuture<Map<UUID, String>>> playerNames) {}

  public MiningAndShopDetails(Sources sources) {
    this.sources = sources;
  }

  public List<DetailStream<?>> streams() {
    return List.of(
        new DetailStream<>(
            DetailsWire.PLAYER_MINING,
            MINING_PERIOD,
            this::readMining,
            new Pages<>(DetailsWire.MAX_PLAYERS, DetailsWire.PlayerMining::new)),
        DetailStream.whole(DetailsWire.SHOP_LISTINGS, SHOP_PERIOD, this::readShops));
  }

  /**
   * A row per player who has mined anything. A reset erases vanilla files after the modules reset,
   * so a player whose reset has not finished is left out. Without the reset module nothing is read.
   */
  private CompletableFuture<List<Row<DetailsWire.Mining>>> readMining() {
    return sources
        .resets()
        .map(resets -> sources.saved().readMining().thenApply(saved -> miningRows(saved, resets)))
        .orElseGet(DetailStream::notCollected);
  }

  private static List<Row<DetailsWire.Mining>> miningRows(
      List<VanillaPlayerData.SavedMining> saved, PendingResets resets) {
    // Asked after the files are read, so a reset that began meanwhile counts.
    return saved.stream()
        .filter(mining -> !mining.mined().isEmpty())
        .filter(mining -> resets.admit(mining.player()) == PendingResets.Admission.ALLOWED)
        .map(mining -> {
          var id = mining.player().toString();
          return new Row<>(
              id, new DetailsWire.Mining(id, mining.capturedAt().toString(), mining.mined()));
        })
        .toList();
  }

  /** One row holding every listing, so a shop that is gone leaves Stats too. */
  private CompletableFuture<List<Row<DetailsWire.ShopListings>>> readShops() {
    return sources
        .shops()
        .map(shops ->
            shops
                .listings()
                .thenCombine(sources.playerNames().get(), MiningAndShopDetails::shopRows))
        .orElseGet(DetailStream::notCollected);
  }

  private static List<Row<DetailsWire.ShopListings>> shopRows(
      List<ShopStatsRead.Listing> listings, Map<UUID, String> playerNames) {
    var shown =
        listings.stream()
            .flatMap(listing ->
                owner(listing.owner(), playerNames).stream().map(owner -> listing(listing, owner)))
            .toList();
    return List.of(new Row<>("all", new DetailsWire.ShopListings(shown)));
  }

  /** Empty for a player Stats cannot name, because it never shows unknown players. */
  private static Optional<DetailsWire.ShopOwner> owner(
      ShopStatsRead.ListingOwner owner, Map<UUID, String> playerNames) {
    var kind = owner.kind().name().toLowerCase(Locale.ROOT);
    return switch (owner.kind()) {
      case PLAYER -> {
        var id = owner.id();
        yield Optional.ofNullable(playerNames.get(id))
            .map(name -> new DetailsWire.ShopOwner(kind, String.valueOf(id), name));
      }
      case TOWN -> Optional.of(new DetailsWire.ShopOwner(kind, null, owner.signName()));
      case ADMIN -> Optional.of(new DetailsWire.ShopOwner(kind, null, SERVER));
    };
  }

  private static DetailsWire.ShopListing listing(
      ShopStatsRead.Listing listing, DetailsWire.ShopOwner owner) {
    var item = listing.item();
    var prices = listing.prices();
    // Stock is in the world's chests, which only the main thread can read, so it is not sent.
    return new DetailsWire.ShopListing(
        listing.shopId(),
        owner,
        new DetailsWire.ShopItem(item.material(), item.special(), item.quantity()),
        new DetailsWire.ShopOffer(prices.buy(), prices.sell(), null));
  }
}
