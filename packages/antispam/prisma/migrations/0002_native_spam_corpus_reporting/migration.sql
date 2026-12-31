SET lock_timeout = '5s';
SET statement_timeout = '30s';

ALTER TABLE account_policies
ADD COLUMN use_native_spam_folder BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE training_labels (
    id TEXT NOT NULL,
    verdict_id TEXT,
    mailbox_message_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    true_verdict TEXT NOT NULL,
    predicted_verdict TEXT,
    predicted_confidence DOUBLE PRECISION,
    was_correction BOOLEAN NOT NULL DEFAULT false,
    from_address TEXT NOT NULL,
    subject TEXT NOT NULL,
    delivered_to TEXT,
    excerpt_text TEXT,
    s3_raw_key TEXT,
    notes TEXT,
    labeled_by TEXT NOT NULL DEFAULT 'operator',
    labeled_at TIMESTAMPTZ (6) NOT NULL DEFAULT current_timestamp,

    CONSTRAINT training_labels_pkey PRIMARY KEY (id)
);

CREATE UNIQUE INDEX training_labels_mailbox_message_id_key
ON training_labels (mailbox_message_id);

CREATE INDEX training_labels_true_verdict_labeled_at_idx
ON training_labels (true_verdict, labeled_at);

CREATE INDEX training_labels_was_correction_labeled_at_idx
ON training_labels (was_correction, labeled_at);

CREATE TABLE abuse_reports (
    id TEXT NOT NULL,
    verdict_id TEXT NOT NULL,
    mailbox_message_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    recipient TEXT NOT NULL,
    status TEXT NOT NULL,
    external_id TEXT,
    error TEXT,
    reported_at TIMESTAMPTZ (6) NOT NULL DEFAULT current_timestamp,

    CONSTRAINT abuse_reports_pkey PRIMARY KEY (id)
);

CREATE UNIQUE INDEX abuse_reports_verdict_id_channel_key
ON abuse_reports (verdict_id, channel);

CREATE INDEX abuse_reports_account_id_reported_at_idx
ON abuse_reports (account_id, reported_at);
