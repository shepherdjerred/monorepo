# Restore Git from a full bundle and its increments

The local prototype captures a bare mirror as one full generation followed
by explicit incremental generations. A generation records the exact refs
and HEAD at capture time, so recovery also preserves branch deletion and a
tag moving to a different commit. A change involving only ref names can
produce a manifest without a new bundle.

Run these commands against a local bare mirror. Save the generation ID from
each `capture` result. The generation directory must be outside the mirror.

```bash
base_id=$(python3 bundle_history.py capture /path/to/mirror.git /path/to/generations)
delta_id=$(python3 bundle_history.py capture /path/to/mirror.git /path/to/generations --parent "$base_id")
python3 bundle_history.py restore /path/to/generations "$delta_id" /path/to/new-restored.git
```

Run `capture` without a parent to start a new full. Keep every parent of
every retained generation. A generation ID hashes its manifest, which
identifies its parent and hashes its bundle. Restore opens the chain from
the full, checks every manifest and pack, and runs `git fsck` before moving
the result into the requested new path. Keep trusted generation IDs with
the backup inventory.

Each capture reads the full chain to verify recovery. The local files are
unencrypted Git data. Treat the Git objects, LFS archive, wiki and issue
backup as a single recovery point. A Git bundle does not contain Git LFS
objects or issue exports.

Use `python3 test_bundle_history.py` to run the isolated restore tests. With
`zstd` installed, the suite also prints a seven-generation size comparison
using a synthetic repository with a 2 MiB base and small daily edits.
