-- Wave 2A: Drop PlexExclusion tables (static .plexignore inside .media-control replaces runtime exclusion probe/proofs)
DROP TABLE IF EXISTS "PlexExclusionProof", "PlexExclusionRun" CASCADE;
