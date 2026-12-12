-- A catalog may trade in Festival Tokens, so every logged trade names its
-- currency; crystal market statistics count crystal trades only. Every row
-- written before this migration was in crystals. SQLite cannot add a NOT NULL
-- column without a default, so the table is rebuilt and copied row for row:
-- the same ids, and the id sequence is kept.
CREATE TABLE shops_trade_v8 (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    source         TEXT    NOT NULL CHECK (source IN ('chest', 'admin', 'catalog')),
    shop_id        INTEGER,
    catalog_id     TEXT,
    customer_id    TEXT    NOT NULL,
    customer_name  TEXT    NOT NULL,
    owner_id       TEXT,
    owner_kind     TEXT,
    direction      TEXT    NOT NULL CHECK (direction IN ('buy', 'sell')),
    item_material  TEXT    NOT NULL,
    quantity       INTEGER NOT NULL CHECK (quantity > 0),
    currency       TEXT    NOT NULL CHECK (currency IN ('crystals', 'festival_tokens')),
    price          BIGINT  NOT NULL CHECK (price > 0),
    at             BIGINT  NOT NULL,
    -- 0 until the owner has been told, on the spot or in the summary on join.
    owner_notified INTEGER NOT NULL CHECK (owner_notified IN (0, 1)),
    CHECK ((source = 'catalog') = (catalog_id IS NOT NULL)),
    CHECK ((source = 'catalog') = (shop_id IS NULL)),
    CHECK ((source = 'chest') = (owner_id IS NOT NULL)),
    -- Only catalogs trade in anything but crystals.
    CHECK (source = 'catalog' OR currency = 'crystals')
);

INSERT INTO shops_trade_v8
    (id, source, shop_id, catalog_id, customer_id, customer_name, owner_id, owner_kind, direction,
     item_material, quantity, currency, price, at, owner_notified)
SELECT id, source, shop_id, catalog_id, customer_id, customer_name, owner_id, owner_kind, direction,
       item_material, quantity, 'crystals', price, at, owner_notified
FROM shops_trade;

-- Keep the AUTOINCREMENT high-water mark, including when the newest rows were deleted.
INSERT INTO sqlite_sequence (name, seq)
SELECT 'shops_trade_v8', seq FROM sqlite_sequence
WHERE name = 'shops_trade'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_trade_v8');

UPDATE sqlite_sequence
SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'shops_trade')
WHERE name = 'shops_trade_v8'
  AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_trade');

DROP TABLE shops_trade;

ALTER TABLE shops_trade_v8 RENAME TO shops_trade;

CREATE INDEX shops_trade_unnotified ON shops_trade (owner_id, owner_notified);
CREATE INDEX shops_trade_catalog_usage ON shops_trade (customer_id, catalog_id, at);

-- A refund that could not be made names its currency too, so staff settle it
-- in the currency that was paid. Every earlier row was crystals.
CREATE TABLE shops_refund_failure_v8 (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    payer_kind    TEXT    NOT NULL,
    payer_id      TEXT    NOT NULL,
    payee_kind    TEXT    NOT NULL,
    payee_id      TEXT    NOT NULL,
    currency      TEXT    NOT NULL CHECK (currency IN ('crystals', 'festival_tokens')),
    amount        BIGINT  NOT NULL CHECK (amount >= 0),
    reason        TEXT    NOT NULL,
    at            BIGINT  NOT NULL,
    held_item     TEXT,
    held_quantity INTEGER CHECK (held_quantity > 0),
    CHECK ((held_item IS NULL) = (held_quantity IS NULL)),
    CHECK (amount > 0 OR held_item IS NOT NULL)
);

INSERT INTO shops_refund_failure_v8
    (id, payer_kind, payer_id, payee_kind, payee_id, currency, amount, reason, at, held_item,
     held_quantity)
SELECT id, payer_kind, payer_id, payee_kind, payee_id, 'crystals', amount, reason, at, held_item,
       held_quantity
FROM shops_refund_failure;

INSERT INTO sqlite_sequence (name, seq)
SELECT 'shops_refund_failure_v8', seq FROM sqlite_sequence
WHERE name = 'shops_refund_failure'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_refund_failure_v8');

UPDATE sqlite_sequence
SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'shops_refund_failure')
WHERE name = 'shops_refund_failure_v8'
  AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_refund_failure');

DROP TABLE shops_refund_failure;

ALTER TABLE shops_refund_failure_v8 RENAME TO shops_refund_failure;
