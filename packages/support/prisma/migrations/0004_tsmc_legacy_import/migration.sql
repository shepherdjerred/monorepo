SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE support_tsmc_import_receipts (
    environment TEXT NOT NULL,
    server TEXT NOT NULL,
    digest TEXT NOT NULL,
    ticket_count BIGINT NOT NULL CHECK (ticket_count >= 0),
    imported_at TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT support_tsmc_import_receipts_pkey PRIMARY KEY (
        environment, server
    )
);

CREATE TABLE support_tsmc_history (
    product TEXT NOT NULL CHECK (product = 'tsmc'),
    environment TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel = 'minecraft'),
    conversation_id TEXT NOT NULL,
    server TEXT NOT NULL,
    legacy_number BIGINT NOT NULL,
    legacy_created_at TIMESTAMPTZ (6) NOT NULL,
    private_evidence JSONB NOT NULL,
    CONSTRAINT support_tsmc_history_number_bounds CHECK (
        legacy_number BETWEEN 1 AND 2147483647
    ),
    CONSTRAINT support_tsmc_history_pkey PRIMARY KEY (
        product, environment, channel, conversation_id
    ),
    CONSTRAINT support_tsmc_history_case_fkey FOREIGN KEY (
        product, environment, channel, conversation_id
    ) REFERENCES support_cases (
        product, environment, channel, conversation_id
    ) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX support_tsmc_history_alias_key ON support_tsmc_history (
    environment, server, legacy_number, legacy_created_at
);
