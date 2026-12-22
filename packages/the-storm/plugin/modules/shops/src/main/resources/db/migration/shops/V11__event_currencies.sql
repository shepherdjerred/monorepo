-- Replace festival_tokens in shops_trade and shops_refund_failure with the
-- twelve per-event seasonal currencies. SQLite cannot alter CHECK constraints
-- in place, so both tables are rebuilt preserving every row and AUTOINCREMENT
-- high-water mark. Any legacy festival_tokens rows migrate to vigil_embers.
CREATE TABLE shops_trade_v11 (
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
    currency       TEXT    NOT NULL CHECK (currency IN (
        'crystals',
        'vigil_embers',
        'frost_marks',
        'heart_charms',
        'lucky_clovers',
        'thaw_blossoms',
        'bloom_petals',
        'sun_motes',
        'skyfire_sparks',
        'tide_pearls',
        'harvest_sheaves',
        'lantern_sweets',
        'hearth_crumbs'
    )),
    price          BIGINT  NOT NULL CHECK (price > 0),
    at             BIGINT  NOT NULL,
    owner_notified INTEGER NOT NULL CHECK (owner_notified IN (0, 1)),
    CHECK ((source = 'catalog') = (catalog_id IS NOT NULL)),
    CHECK ((source = 'catalog') = (shop_id IS NULL)),
    CHECK ((source = 'chest') = (owner_id IS NOT NULL)),
    CHECK (source = 'catalog' OR currency = 'crystals')
);

INSERT INTO shops_trade_v11
    (id, source, shop_id, catalog_id, customer_id, customer_name, owner_id, owner_kind, direction,
     item_material, quantity, currency, price, at, owner_notified)
SELECT id, source, shop_id, catalog_id, customer_id, customer_name, owner_id, owner_kind, direction,
       item_material, quantity,
       CASE currency WHEN 'festival_tokens' THEN 'vigil_embers' ELSE currency END,
       price, at, owner_notified
FROM shops_trade;

INSERT INTO sqlite_sequence (name, seq)
SELECT 'shops_trade_v11', seq FROM sqlite_sequence
WHERE name = 'shops_trade'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_trade_v11');

UPDATE sqlite_sequence
SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'shops_trade')
WHERE name = 'shops_trade_v11'
  AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_trade');

DROP TABLE shops_trade;

ALTER TABLE shops_trade_v11 RENAME TO shops_trade;

CREATE INDEX shops_trade_unnotified ON shops_trade (owner_id, owner_notified);
CREATE INDEX shops_trade_catalog_usage ON shops_trade (customer_id, catalog_id, at);

CREATE TABLE shops_refund_failure_v11 (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    payer_kind    TEXT    NOT NULL,
    payer_id      TEXT    NOT NULL,
    payee_kind    TEXT    NOT NULL,
    payee_id      TEXT    NOT NULL,
    currency      TEXT    NOT NULL CHECK (currency IN (
        'crystals',
        'vigil_embers',
        'frost_marks',
        'heart_charms',
        'lucky_clovers',
        'thaw_blossoms',
        'bloom_petals',
        'sun_motes',
        'skyfire_sparks',
        'tide_pearls',
        'harvest_sheaves',
        'lantern_sweets',
        'hearth_crumbs'
    )),
    amount        BIGINT  NOT NULL CHECK (amount >= 0),
    reason        TEXT    NOT NULL,
    at            BIGINT  NOT NULL,
    held_item     TEXT,
    held_quantity INTEGER CHECK (held_quantity > 0),
    CHECK ((held_item IS NULL) = (held_quantity IS NULL)),
    CHECK (amount > 0 OR held_item IS NOT NULL)
);

INSERT INTO shops_refund_failure_v11
    (id, payer_kind, payer_id, payee_kind, payee_id, currency, amount, reason, at, held_item,
     held_quantity)
SELECT id, payer_kind, payer_id, payee_kind, payee_id,
       CASE currency WHEN 'festival_tokens' THEN 'vigil_embers' ELSE currency END,
       amount, reason, at, held_item, held_quantity
FROM shops_refund_failure;

INSERT INTO sqlite_sequence (name, seq)
SELECT 'shops_refund_failure_v11', seq FROM sqlite_sequence
WHERE name = 'shops_refund_failure'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_refund_failure_v11');

UPDATE sqlite_sequence
SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'shops_refund_failure')
WHERE name = 'shops_refund_failure_v11'
  AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'shops_refund_failure');

DROP TABLE shops_refund_failure;

ALTER TABLE shops_refund_failure_v11 RENAME TO shops_refund_failure;
