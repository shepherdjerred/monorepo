# Verify attachments after an isolated restore

Recover the database and attachment storage for the same recovery point. Use the
compatible application release and keep the database and files isolated from
production. Stop application writes while checking the recovered copy.

For Tracker, point `psql` at the recovered database using the connection and
credentials for that environment. Restore the corresponding decrypted
`tracker-attachments` objects to a directory with `attachments/` at its root.

```sh
set -o pipefail
psql -XqAt -v ON_ERROR_STOP=1 -f tracker.sql |
  bun verify-attachments.ts tracker /path/to/restored-tracker-attachments -
```

For Storm Forum, point the MariaDB client at the recovered XenForo database and
use the recovered files volume as the root. The query checks the main attachment
files. A custom XenForo path stops verification so it can be resolved with
the corresponding XenForo release.

```sh
set -o pipefail
mariadb --batch --raw --skip-column-names < storm-forum.sql |
  bun verify-attachments.ts storm-forum /path/to/restored-forum-files -
```

Run the commands from this directory. The verifier prints counts only. It exits
with status 1 for missing files, wrong sizes or Tracker digest mismatches, and
status 2 if it cannot read or validate the input. A successful run verifies the
exported references against the restored files. Keep the backup ID, source
timestamps, and reported counts with the recovery evidence.
