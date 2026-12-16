package com.shepherdjerred.thestorm.shops.domain.shop;

import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;

/** Why a player may not make the shop their sign asks for. */
public sealed interface CreationProblem {

  /** Admin shops need the admin permission. */
  record NotAdmin() implements CreationProblem {}

  /** Chest shops need Shopkeeper I. */
  record NotShopkeeper() implements CreationProblem {}

  /** The creator already owns as many shops as their Shopkeeper level allows. */
  record LimitReached(int limit) implements CreationProblem {}

  /** A chest shop's sign must hang on a shop container. */
  record NoContainer() implements CreationProblem {}

  /** Someone else's shop already trades from this container. */
  record ContainerTaken() implements CreationProblem {}

  /**
   * An admin shop whose prices would let players buy from one server shop and sell to another (or
   * this one) in a loop.
   *
   * @param with the server shop it would loop with
   */
  record PriceLoop(String with) implements CreationProblem {}

  /**
   * An admin shop may not trade a shulker box, bundle or other container with items inside: its
   * endless stock would hand out endless copies of what is inside.
   */
  record HoldsItems() implements CreationProblem {}

  /** An item reserved for the player market. */
  record PlayerTradeOnly() implements CreationProblem {}

  /** A sentence for the creator. */
  default String describe() {
    return switch (this) {
      case NotAdmin() -> ShopsCopy.creationNotAdmin();
      case NotShopkeeper() -> ShopsCopy.creationNotShopkeeper();
      case LimitReached(var limit) ->
          limit == 1
              ? ShopsCopy.creationLimitReachedOne(limit)
              : ShopsCopy.creationLimitReachedMany(limit);
      case NoContainer() -> ShopsCopy.creationNoContainer();
      case ContainerTaken() -> ShopsCopy.creationContainerTaken();
      case HoldsItems() -> ShopsCopy.creationHoldsItems();
      case PlayerTradeOnly() -> ShopsCopy.creationPlayerTradeOnly();
      case PriceLoop(var with) -> ShopsCopy.creationPriceLoop(with);
    };
  }
}
