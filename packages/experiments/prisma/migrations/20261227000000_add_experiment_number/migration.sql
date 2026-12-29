-- Add nullable column first so existing rows can be backfilled safely
ALTER TABLE "experiments" ADD COLUMN "number" INTEGER;

-- Backfill existing experiments in creation order (state.createdAt / updated_at, id)
WITH numbered AS (
    SELECT
        "id",
        ROW_NUMBER() OVER (
            ORDER BY COALESCE(("state"->>'createdAt')::timestamptz, "updated_at") ASC, "id" ASC
        ) AS rn
    FROM "experiments"
)
UPDATE "experiments" AS e
SET "number" = numbered.rn
FROM numbered
WHERE e."id" = numbered."id";

-- Create sequence owned by experiments.number and advance it to max(number)
CREATE SEQUENCE "experiments_number_seq" OWNED BY "experiments"."number";

SELECT setval(
    '"experiments_number_seq"',
    COALESCE((SELECT MAX("number") FROM "experiments"), 1),
    (SELECT COUNT(*) > 0 FROM "experiments")
);

-- Attach default, enforce NOT NULL, and add unique index
ALTER TABLE "experiments"
    ALTER COLUMN "number" SET DEFAULT nextval('"experiments_number_seq"'),
    ALTER COLUMN "number" SET NOT NULL;

CREATE UNIQUE INDEX "experiments_number_key" ON "experiments"("number");
