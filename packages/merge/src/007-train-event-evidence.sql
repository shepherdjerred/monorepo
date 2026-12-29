-- Optional diagnostics for a single result. Old writers omit the column.
ALTER TABLE merge_train_events ADD COLUMN IF NOT EXISTS evidence jsonb;
