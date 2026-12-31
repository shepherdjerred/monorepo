# Mailbox (`@shepherdjerred/mailbox`)

First-party web service (bun runtime).

- **Tailnet host:** `mailbox.tailnet-1a49.ts.net`
- **Port:** `7496` (smoke: `17496`)
- **Database:** postgres

## What is synced and stored

While the `mailbox-sync-enabled` flag is on, each account is polled once a
minute, in this order:

1. **INBOX.** Every new message is stored.
2. **Finance mail outside INBOX**, for receipts that are filtered or archived.
   The mail server is searched for the sender domains in
   `src/finance/relevance.ts`, starting 180 days back, and only mail whose
   sender address is in one of those domains is stored. Advertising from shops
   is dropped. Gmail is searched in the folder flagged `\All`. Servers without
   one are searched in every folder except INBOX, junk, trash, drafts, and sent.

The second pass opens folders with `EXAMINE` and reads with `BODY.PEEK`, so it
cannot change the mailbox. It downloads at most 25 messages per account per
pass, oldest first, and saves its position (`mailbox_folders.last_seen_uid`)
after every five, so a restart continues where it stopped. With no backlog it
runs every ten minutes. Limits are in `src/sync/archive-sync.ts`.

A message is stored once per account. The second pass skips a message that is
already stored, whatever folder it was found in, and never records a move.

Each message keeps its headers and a 4 KB excerpt. Finance mail also keeps its
full text, up to 256 KB, in `mailbox_messages.raw_body`; HTML is converted to
text with one table row per line. Attachments and the original message are not
kept. `GET /api/v1/events` returns that text as `rawBody` and ends a page early
at 768 KiB, because Finance accepts requests of up to 1 MiB.

The search does not go back when a sender domain is added. To search old mail
for it, add a migration that sets `last_seen_uid` to 0 on folders other than
INBOX. Messages that are already stored are skipped.

## Verification

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/mailbox
```

## Endpoints

- `GET /healthz` — liveness probe
- `GET /readyz` — readiness probe
- `GET /metrics` — Prometheus metrics
- `GET /api/v1/events?sinceSeq=&limit=` — JSON event pages, used by Finance
- `GET /v1/events?since=` — server-sent event stream
- `/trpc/*` — typed API with scoped consumer tokens
