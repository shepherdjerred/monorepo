ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN draft TEXT;
ALTER TABLE chats ADD COLUMN queue TEXT NOT NULL DEFAULT '[]';
ALTER TABLE chats ADD COLUMN session_caps TEXT;
ALTER TABLE chats ADD COLUMN provider_turn TEXT;
ALTER TABLE chats ADD COLUMN snippet TEXT NOT NULL DEFAULT '';
ALTER TABLE chats ADD COLUMN latest INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN fork_source TEXT;
ALTER TABLE chats ADD COLUMN fork_seq INTEGER;
UPDATE chats SET updated_at = unixepoch();
CREATE INDEX recent_chats ON chats(pinned DESC, updated_at DESC, id DESC) WHERE ready=1;
CREATE TABLE operations(chat TEXT REFERENCES chats(id) ON DELETE CASCADE,id TEXT, action TEXT NOT NULL, PRIMARY KEY(chat,id));
CREATE TABLE selections(chat TEXT REFERENCES chats(id) ON DELETE CASCADE,id TEXT,value TEXT NOT NULL,PRIMARY KEY(chat,id));
CREATE TABLE forks(creation_id TEXT PRIMARY KEY,source TEXT NOT NULL,body TEXT NOT NULL,child TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0);
CREATE TABLE read_positions(chat TEXT REFERENCES chats(id) ON DELETE CASCADE, device TEXT, seq INTEGER NOT NULL, PRIMARY KEY(chat,device));
CREATE TABLE attachment_blobs(id TEXT PRIMARY KEY, content BLOB NOT NULL);
CREATE TABLE attachments(chat TEXT REFERENCES chats(id) ON DELETE CASCADE, id TEXT, blob TEXT NOT NULL REFERENCES attachment_blobs(id), name TEXT NOT NULL, mime TEXT NOT NULL, PRIMARY KEY(chat,id));
CREATE INDEX attachment_contents ON attachments(blob);
CREATE VIRTUAL TABLE history_search USING fts5(chat UNINDEXED, text, seq UNINDEXED, tokenize='unicode61');
CREATE TABLE search_buffer(chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, seq INTEGER NOT NULL);
CREATE TABLE search_activity(
    chat TEXT REFERENCES chats(id) ON DELETE CASCADE,
    id TEXT, first_seq INTEGER NOT NULL, latest INTEGER NOT NULL,
    indexed INTEGER, PRIMARY KEY(chat,id)
);
CREATE TRIGGER chat_added AFTER INSERT ON chats BEGIN
    UPDATE chats SET updated_at = unixepoch() WHERE id = NEW.id;
    INSERT INTO history_search(chat,text,seq) VALUES(NEW.id,NEW.title,0);
END;
CREATE TRIGGER title_changed AFTER UPDATE OF title ON chats WHEN NEW.title != OLD.title BEGIN
    DELETE FROM history_search WHERE chat=NEW.id AND seq=0;
    INSERT INTO history_search(chat,text,seq) VALUES(NEW.id,NEW.title,0);
END;
CREATE TRIGGER chat_removed AFTER DELETE ON chats BEGIN
    DELETE FROM history_search WHERE chat=OLD.id;
END;
INSERT INTO history_search(chat,text,seq) SELECT id,title,0 FROM chats;
PRAGMA user_version=4;
