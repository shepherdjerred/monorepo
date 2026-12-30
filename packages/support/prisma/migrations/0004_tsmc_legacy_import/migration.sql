CREATE TABLE support_tsmc_import_receipts (
    environment TEXT NOT NULL,
    server TEXT NOT NULL,
    digest TEXT NOT NULL,
    ticket_count INTEGER NOT NULL,
    imported_at TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT support_tsmc_import_receipts_pkey PRIMARY KEY (
        environment, server
    )
);

CREATE TABLE support_tsmc_history (
    case_number INTEGER NOT NULL,
    environment TEXT NOT NULL,
    server TEXT NOT NULL,
    legacy_number INTEGER NOT NULL,
    legacy_created_at TIMESTAMPTZ (6) NOT NULL,
    private_evidence JSONB NOT NULL,
    CONSTRAINT support_tsmc_history_pkey PRIMARY KEY (case_number),
    CONSTRAINT support_tsmc_history_case_number_fkey FOREIGN KEY (
        case_number
    ) REFERENCES support_cases (number) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX support_tsmc_history_alias_key ON support_tsmc_history (
    environment, server, legacy_number, legacy_created_at
);
