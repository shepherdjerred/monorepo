# Better Skill Capped manifest contract

The Zod schema in `src/index.ts` is shared by the Better Skill Capped browser
app and the Temporal activity that publishes the daily manifest. A fetched
manifest must pass this contract before the publisher replaces the current
catalog object in S3. `MANIFEST_SCHEMA_VERSION` also busts the browser's
persisted cache when the accepted shape changes.
