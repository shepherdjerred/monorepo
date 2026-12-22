ALTER TABLE spend_events
    ADD COLUMN cost_basis TEXT
        CHECK (cost_basis IN ('unknown', 'catalog', 'provider_reported', 'api_equivalent', 'recorded'));

ALTER TABLE trace_archive_index
    ADD COLUMN cost_basis TEXT
        CHECK (cost_basis IN ('unknown', 'catalog', 'provider_reported', 'api_equivalent', 'recorded')),
    ADD COLUMN cost_basis_model TEXT;
