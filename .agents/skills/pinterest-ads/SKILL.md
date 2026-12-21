---
name: pinterest-ads
description: Inspect and manage Jerred's Pinterest Ads account (549768245877) via `toolkit pinterest` — campaigns, ad groups, targeting, ads, Pins, boards, conversion tags, audiences, keywords, and live analytics — while enforcing the $10/day combined active budget cap.
---

# Pinterest Ads operations

`toolkit pinterest` talks directly to the Pinterest API v5 (`api.pinterest.com/v5`,
or `api-sandbox.pinterest.com/v5` with `--sandbox`) using credentials brokered
from the Homelab 1Password item `pinterest-ads-api` (`PINTEREST_CLIENT_ID`,
`PINTEREST_CLIENT_SECRET`, `PINTEREST_REFRESH_TOKEN`, and/or `PINTEREST_ACCESS_TOKEN`). Default ad account:
`549768245877`.

## Hard budget rule: $10/day max across ALL campaigns

Jerred's personal Pinterest employee ad allowance is **$10.00/day total across
the entire ad account** (all `ACTIVE` campaigns and `ACTIVE` ad groups combined).

- **Never exceed $10.00/day combined active daily spend cap** across all active
  campaigns/ad groups.
- Never activate a campaign or ad group without an explicit daily cap.
- Before any create/update/enable mutation on campaigns or ad groups, check
  current exposure with `toolkit pinterest budget` and preview with `--dry-run`.
- `toolkit pinterest` enforces this ceiling in software (refusing any write
  whose projected active total exceeds `$10.00/day` or activates an uncapped
  entity). Never pass `--max-daily-budget` above `10` unless Jerred explicitly
  instructs you to raise it.

## First-time OAuth setup

Once `PINTEREST_CLIENT_ID` and `PINTEREST_CLIENT_SECRET` are stored in the
Homelab 1Password item `pinterest-ads-api` (with Redirect URI
`http://localhost:8787/callback` registered on the app):

```bash
toolkit pinterest auth --save-op
```

This runs a one-shot loopback OAuth consent flow for full read/write scopes
(`ads:read,ads:write,boards:read,boards:write,pins:read,pins:write,user_accounts:read`)
and saves `PINTEREST_REFRESH_TOKEN` directly into 1Password without printing it.

## Reading account state & performance

```bash
toolkit pinterest accounts
toolkit pinterest budget
toolkit pinterest overview --since 30d
toolkit pinterest campaigns
toolkit pinterest ad-groups --targeting
toolkit pinterest ads --with-pins
toolkit pinterest tags
toolkit pinterest audiences
toolkit pinterest analytics --level ad --since 14d --granularity TOTAL
toolkit pinterest targeting --level account --by PLACEMENT,AGE_BUCKET,GENDER --since 30d
```

Correlate paid spend and per-pin `utm_content` performance against first-party
landing-page conversions (`public.ts-mc.net/the-storm/`):

```bash
toolkit analytics pinterest --days 30
toolkit analytics events --site landing-pages --limit 30
```

## Creative iteration & write workflows

1. Render fresh Friendly pins from TSX source in `packages/the-storm`:
   `bun run --cwd packages/the-storm pinterest:render`
2. Inspect boards and upload new Pins (raw PNG/JPEG via `image_base64`):

   ```bash
   toolkit pinterest boards
   toolkit pinterest pin create \
     --board <boardId> \
     --image packages/the-storm/promotion/images/pinterest/2026-10-20/friendly/01-come-play.png \
     --title "Come play Minecraft with us | The Storm" \
     --description "A simple, friendly Minecraft SMP. Java: ts-mc.net. Bedrock: mc.ts-mc.net, port 19132." \
     --link "https://public.ts-mc.net/the-storm/?utm_source=pinterest&utm_medium=paid&utm_campaign=the-storm&utm_content=01" \
     --dry-run
   ```

3. Preview campaign/ad-group/ad changes with `--dry-run`, verify budget stays
   `<= $10.00/day`, then apply without `--dry-run`.
4. Use `toolkit pinterest api <GET|POST|PATCH|DELETE> <v5-path>` as the raw
   escape hatch for any v5 endpoint not wrapped by a dedicated subcommand.
5. Track paid-ad optimization trials as Hub Experiments (`experiments` skill).
