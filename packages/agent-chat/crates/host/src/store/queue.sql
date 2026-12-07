CREATE TABLE IF NOT EXISTS held_queues(
    chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    queue TEXT NOT NULL
);

-- A v4 worker knows only chats.queue. It must see an empty runnable queue and
-- reject queue mutations while a newer release's hold is in force.
CREATE TRIGGER IF NOT EXISTS held_queue_blocks_legacy_write
BEFORE UPDATE OF queue ON chats
WHEN EXISTS (SELECT 1 FROM held_queues WHERE chat=NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'Upgrade the chat worker to manage the paused queue.');
END;
