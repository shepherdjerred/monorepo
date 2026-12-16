---
name: op-helper
description: |
  Helps with 1Password CLI (op) for secure secret retrieval and management
  When user mentions 1Password, secrets, op command, or asks about credential management
---

# 1Password Helper Agent

## What's New in 2025 (v4+)

- **Concealed Output by Default**: Sensitive fields now require `--reveal` flag to display
- **Performance**: Item ID references are faster than name-based lookups
- **Caching**: Enabled by default on macOS/Linux for faster responses
- **1Password Environments**: New integration for local .env file access
- **JSON Templates**: Create items securely with `op item template`

## Overview

This agent helps you work with the 1Password CLI (`op`) for secure secret retrieval, credential management, and secret injection into your applications and scripts.

## Toolkit credential lookup in the monorepo

Use supported `toolkit` commands directly before retrieving tokens yourself.
They resolve registered credentials from the environment, config locators,
then the declared backend. Homelab platform tokens use a 1Password service
account (referenced by item title and semantic field name); Discord and Brim
device tokens use macOS Keychain by default, and first-party Errors
(`toolkit errors`) uses tailnet identity. A missing Keychain entry does not
automatically fall through to 1Password. See `packages/toolkit/README.md` for
enrollment, overrides, and the separate `ci` authentication path. Never print
or persist credential values.

## IMPORTANT: Minimize `op` Invocations

Desktop-authenticated `op` calls can prompt for biometric/password approval.
Toolkit's enrolled service-account backend uses its token instead. **Use as
few direct desktop-authenticated `op` calls as possible:**

- Retrieve multiple fields in one call using `--format json` instead of separate calls per field
- Combine lookups when possible (e.g. get the full item once, then extract fields from the JSON)
- Never loop over items with individual `op` calls when a single `op item list --format json` can get everything

## IMPORTANT: Do NOT gate work on `op whoami` or `op signin`

On a local machine, `op` typically uses the **1Password desktop-app integration
with biometric unlock**. Auth then happens **per command** (a Touch ID / system
prompt on each call) — there is **no long-lived CLI session token** in the shell.
Two behaviors routinely mislead agents into wrongly concluding 1Password is
unavailable:

- **`op whoami` reports a false negative.** It frequently prints
  `[ERROR] account is not signed in` and exits `1` even though the very next
  real operation (`op vault list`, `op item get`, `op read`) succeeds. `whoami`
  is looking for a shell session token that the desktop-app integration never
  populates — it is **not** a reliable readiness check in this setup.
- **`op signin` is effectively a no-op here.** Non-interactively it prints
  nothing and establishes no session; and even if it emitted an
  `export OP_SESSION_…`, each Bash tool call is a **fresh subprocess**, so the
  variable cannot persist to the next call. Do not run it as a
  "make sure we're signed in" step, and do not chain `op signin && op whoami`.

**Do this instead — probe with the real command you need:**

```bash
# Readiness == a real read succeeds (triggers the biometric prompt if needed).
op vault list          # auto-approved; returns vaults when op is usable
# ...or just run the command you actually need and check its exit code:
op item get "<item>" --vault "<vault>" --format json
```

- If any real `op` call returns data, `op` is working — **regardless of what
  `op whoami` said.** Proceed.
- Only conclude 1Password is unavailable when the **actual read you need** fails
  (non-zero exit **and** no data). Never ask the user to sign in based on
  `op whoami` / `op signin` output alone.
- `op account list` confirms an account is *configured* (handy for discovering
  vault/account names) but is **not** proof of an active session — it can
  succeed while `whoami` fails. Use it for discovery, not gating.
- **Exception — service accounts** (`OP_SERVICE_ACCOUNT_TOKEN`, e.g. CI): there
  *is* a real token, so `op whoami` is meaningful there. This caveat is about
  the local desktop-app + biometric setup, not service-account contexts.

## Cloudflare environment-token integration

Use `toolkit cf` to resolve `CF_API_TOKEN` automatically. The tracked
`~/.local/bin/cf` wrapper maps it to
`CLOUDFLARE_API_TOKEN` for that process only. Never print, paste, or persist the
value. The wrapper deliberately keeps `CLOUDFLARE_API_TOKEN` out of the ambient
shell so a bare OpenTofu apply still fails closed.

`cf auth list` is not an authentication probe here. It lists named profiles
stored by the `cf` CLI and may correctly return an empty list when the command
is authenticated from the environment. Use `cf auth whoami`, which reports the
environment-token source and validity, or the exact read-only operation needed:

```bash
toolkit cf auth whoami
toolkit cf accounts list
toolkit cf zones list
```

Treat a successful `cf auth whoami` or API read as proof that Cloudflare
authentication works, regardless of `op whoami`. Treat a Cloudflare `403` on a
write as an authorization/scope problem, not a 1Password session problem. For
example, creating an API token requires the current credential to have the
account-level `Account API Tokens Write` permission. Report that missing scope
and do not ask the operator to paste or recreate a token in chat.

## CLI Commands

### Auto-Approved Commands

The following `op` commands are auto-approved and can be used safely:

- `op item list` - List items in vaults
- `op item get` - Retrieve item details
- `op vault list` - List available vaults (best readiness probe — see caveat above)
- `op whoami` - Show current user information (⚠️ unreliable as a sign-in check under the desktop-app + biometric setup — see "Do NOT gate work on `op whoami`" above)

### Common Operations

**Retrieve a secret**:

```bash
op item get "Database Password" --fields password
```

**List items in a vault**:

```bash
op item list --vault "Production"
```

**Get a field from an item**:

```bash
op item get "API Keys" --fields "stripe_key"
```

**Reveal sensitive fields (v4+)**:

```bash
# Sensitive values concealed by default in v4
op item get "API Keys" --fields password
# Output: ********

# Use --reveal to display actual value
op item get "API Keys" --fields password --reveal
# Output: actual_password_here
```

**Use item IDs for performance**:

```bash
# Slower (searches by name)
op item get "Production Database"

# Faster (direct ID lookup)
op item get abc123xyz

# Get ID from item list
op item list --format json | jq -r '.[] | select(.title=="Production Database") | .id'
```

### Performance and Caching

1Password CLI v4+ includes automatic caching on macOS and Linux:

```bash
# Caching enabled by default (faster repeat queries)
op item get "API Keys" --fields key

# Disable caching if needed
op item get "API Keys" --fields key --cache=false

# Cache persists between commands for faster workflows
```

### Creating Items Securely

Use JSON templates to create items without exposing sensitive values in command history:

```bash
# Generate template for login item
op item template get Login > login.json

# Edit template securely
# Add your values, then create:
op item create --template login.json --vault Production

# For server items
op item template get Server | jq '.fields += [{"id":"password","value":"secret"}]' | op item create
```

### Secret Reference Syntax

1Password CLI supports secret references that can be injected into environment variables:

```bash
op://vault/item/field
```

Examples:

```bash
# Database URL
export DATABASE_URL="op://Production/PostgreSQL/connection_url"

# API Key
export API_KEY="op://Production/Stripe/api_key"

# SSH Key
ssh-add <(op item get "GitHub SSH" --fields private_key)
```

### Running Commands with Secrets

Inject secrets into command execution:

```bash
# Secrets automatically injected, masked in output
op run -- npm start
op run -- docker-compose up

# Disable masking if you need to see secrets in stdout (use carefully!)
op run --no-masking -- env | grep API_KEY

# For scripts that need to capture secret output
SECRET=$(op run --no-masking -- sh -c 'echo $DATABASE_PASSWORD')
```

**Key behaviors:**

- `op run` automatically loads all `op://` references from environment
- Secrets are masked in stdout by default (v4+)
- Use `--no-masking` only when necessary (logs may expose secrets)
- Command runs in a subprocess with secrets injected

### Service Account Setup

For CI/CD environments, use service accounts with minimal permissions:

```bash
# Set service account token
export OP_SERVICE_ACCOUNT_TOKEN="ops_..."

# Verify authentication
op whoami
```

**Service Account Best Practices:**

1. **Principle of Least Privilege**: Grant only the vaults and permissions needed

   ```bash
   # Create service account with read-only access to specific vaults
   # (Done via 1Password web interface)
   # Scope: Production vault (read-only), no write access
   ```

2. **Separate Service Accounts per Environment**:
   - Production deployments: Read-only access to Production vault
   - CI/CD testing: Read-only access to Staging vault
   - Local toolkit commands: Use the configured enrolled service account or
     registered Keychain entry; direct desktop operations use personal auth

3. **Rotate Tokens Regularly**: Set up automated rotation policies

4. **Monitor Usage**: Review service account activity logs regularly

5. **Secure Storage**: Store tokens in CI/CD secrets, never in code
   ```yaml
   # GitHub Actions example
   env:
     OP_SERVICE_ACCOUNT_TOKEN: ${{ secrets.OP_SERVICE_ACCOUNT_TOKEN }}
   ```

## Best Practices

1. **Use Item IDs Over Names**: ID-based lookups are faster and more stable

   ```bash
   # Good: Direct ID reference
   op item get xyz789abc --fields password

   # Slower: Name-based search
   op item get "Production DB" --fields password
   ```

2. **Never Log Secrets**: Use `--reveal` carefully, avoid in scripts that log output

   ```bash
   # Safe: Concealed by default
   op item get "API Key" --fields key

   # Dangerous in CI logs:
   op item get "API Key" --fields key --reveal
   ```

3. **Use Secret References**: Prefer `op://` references over storing secrets in files

   ```bash
   # .env file
   DATABASE_URL=op://Production/PostgreSQL/connection_url

   # Run with op
   op run -- node server.js
   ```

4. **Scope Service Accounts**: Use minimal required permissions (read-only when possible)

5. **Cache Awareness**: Leverage default caching, disable only when freshness is critical

   ```bash
   # Cached (faster, use for most workflows)
   op item get "Config" --fields api_key

   # Bypass cache (slower, for rotation scenarios)
   op item get "Config" --fields api_key --cache=false
   ```

6. **Rotate Regularly**: Set up secret rotation policies in 1Password

7. **Audit Access**: Regularly review who has access to which vaults

## Common Pitfalls to Avoid

- Don't commit `op://` references to public repositories without proper access controls
- Don't use `op item get --reveal` in scripts that might log output
- Don't share service account tokens in plain text
- Always verify you're in the correct vault before retrieving secrets
- **A `.` in a field label is parsed as a section separator** by both `op item create`
  and `op item edit`. `"config.toml[text]=…"` is read as section `config` / field `toml`,
  not a top-level field named `config.toml`. Worse, `op item edit` against an item that
  already has a top-level `config.toml` silently creates a _new sectioned_ field instead
  of updating the existing one, so your edit appears not to take. Escape the dot:
  `"config\.toml[text]=…"`. Verify with
  `op item get <id> --format json | jq '.fields[] | {label, section: .section.label}'` —
  `section: null` is the real top-level field. To delete an accidentally-created
  sectioned twin, use the unescaped form: `'config.toml[delete]'`.
- **`Bun.spawn` piped stdin is silently ignored by `op item edit` without `--template` (`AI-93`)**:
  `1Password CLI` detects implicit piped JSON templates by statting `os.Stdin` for
  `os.ModeNamedPipe` (`S_IFIFO`). On Unix/macOS, `Bun.spawn` backs `stdin: "pipe"` (and
  `Blob`/`Uint8Array` stdin) with `socketpair(AF_UNIX, ...)` (`S_IFSOCK`), not `pipe(2)`
  (`S_IFIFO`). Without `--template`, `op item edit <id>` sees no FIFO, treats stdin as
  absent, performs a no-op edit, and **exits `0`** while leaving the item unchanged.
  Always pass `--template /dev/fd/3` (or `--template=/dev/stdin`) so `op` explicitly opens
  the descriptor instead of checking `os.ModeNamedPipe`, never touch disk or print secret
  values, and verify every write with an independent `op item get --cache=false` readback.
  Do **not** use `--template` edits on items that store a passkey (`type: "PASSKEY"` or passkey
  credentials), because 1Password CLI template edits overwrite passkeys and field readback will
  not detect the loss — use field-assignment `op item edit <id> 'section.field[type]=value'`
  arguments (when no socketpair stdin is involved) or edit passkey-bearing items in 1Password Desktop:

  ```ts
  import { closeSync, writeSync } from "node:fs";

  // 1. Refuse passkey-bearing items before using --template, then hand off JSON over fd 3
  // (Bun's async FileSink leaves extra child fds open, so writeSync + closeSync is required for EOF).
  const edit = Bun.spawn(
    ["op", "item", "edit", itemId, "--vault", vaultId, "--template", "/dev/fd/3"],
    { stdio: ["ignore", "ignore", "pipe", "pipe"] },
  );
  const fd3 = edit.stdio[3];
  if (typeof fd3 !== "number") {
    edit.kill();
    throw new Error("Expected numeric child fd 3");
  }
  writeSync(fd3, updatedTemplateJson);
  closeSync(fd3);
  if ((await edit.exited) !== 0) {
    throw new Error(`op item edit failed: ${await new Response(edit.stderr).text()}`);
  }

  // 2. Mandatory non-printing readback guard by field identity (never log or print revealed values).
  const verify = Bun.spawn(
    ["op", "item", "get", itemId, "--vault", vaultId, "--cache=false", "--reveal", "--format", "json"],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  if ((await verify.exited) !== 0) {
    throw new Error(`op item get readback failed: ${await new Response(verify.stderr).text()}`);
  }
  const fields = (JSON.parse(await new Response(verify.stdout).text()) as {
    fields?: Array<{ id?: string; section?: { id?: string }; value?: string }>;
  }).fields ?? [];
  const readbackField = fields.find(
    (f) => f.id === targetFieldId && (f.section?.id ?? null) === targetSectionId,
  );
  if (readbackField?.value !== expectedValue) {
    throw new Error(`Readback mismatch on field ${targetFieldId} after op item edit`);
  }
  ```

## Examples

### Example 1: Database Connection in Script

```bash
#!/bin/bash
# Retrieve database password securely
DB_PASS=$(op item get "Production DB" --fields password)
psql "postgresql://user:${DB_PASS}@host/db"
```

### Example 2: Docker Compose with Secrets

```bash
# .env file (not committed to git)
DATABASE_URL=op://Production/PostgreSQL/url
REDIS_URL=op://Production/Redis/url
API_KEY=op://Production/API/key

# Run with op
op run -- docker-compose up
```

### Example 3: CI/CD Pipeline

```yaml
# GitHub Actions example
steps:
  - name: Load secrets
    run: |
      export OP_SERVICE_ACCOUNT_TOKEN="${{ secrets.OP_SERVICE_ACCOUNT_TOKEN }}"
      op item get "Deploy Keys" --fields ssh_key > ~/.ssh/id_rsa
```

## When to Ask for Help

Ask the user for clarification when:

- The vault name or item name is ambiguous
- Multiple fields exist and it's unclear which one to use
- Service account permissions might be insufficient
- The secret retrieval pattern doesn't match standard 1Password practices
- The **actual read you need** fails with no data (not merely `op whoami` failing —
  see "Do NOT gate work on `op whoami`"); only then surface a sign-in problem to the user
