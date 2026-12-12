-- Retain the type of the shop owner even after the shop is removed.
ALTER TABLE shops_trade ADD COLUMN owner_kind TEXT;
UPDATE shops_trade SET owner_kind = (
  SELECT owner_kind FROM shops_shop WHERE shops_shop.id = shops_trade.shop_id
    AND shops_shop.owner_id = shops_trade.owner_id
) WHERE source = 'chest';
