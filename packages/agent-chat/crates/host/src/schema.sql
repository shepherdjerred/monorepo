CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE);
CREATE TABLE chats(
    id TEXT PRIMARY KEY,
    creation_id TEXT NOT NULL UNIQUE,
    request TEXT NOT NULL,
    project TEXT NOT NULL REFERENCES projects(id),
    provider TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    ready INTEGER NOT NULL DEFAULT 0,
    directory TEXT,
    resume TEXT,
    options TEXT
);
CREATE TABLE events(
    chat TEXT NOT NULL REFERENCES chats(id),
    seq INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(chat,seq)
);
CREATE TABLE commands(
    chat TEXT NOT NULL REFERENCES chats(id),
    id TEXT NOT NULL,
    body TEXT NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY(chat,id),
    FOREIGN KEY(chat,seq) REFERENCES events(chat,seq)
);
CREATE TABLE devices(token_hash TEXT PRIMARY KEY, name TEXT NOT NULL);
PRAGMA user_version=1;
