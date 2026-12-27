-- Add nullable column first so existing rows can be backfilled safely
ALTER TABLE "issues" ADD COLUMN "number" INTEGER;

-- Backfill existing issues in creation order (first_seen, id)
WITH numbered AS (
    SELECT "id", ROW_NUMBER() OVER (ORDER BY "first_seen" ASC, "id" ASC) AS rn
    FROM "issues"
)
UPDATE "issues" AS i
SET "number" = numbered.rn
FROM numbered
WHERE i."id" = numbered."id";

-- Create sequence owned by issues.number and advance it to max(number)
CREATE SEQUENCE "issues_number_seq" OWNED BY "issues"."number";

SELECT setval(
    '"issues_number_seq"',
    COALESCE((SELECT MAX("number") FROM "issues"), 1),
    (SELECT COUNT(*) > 0 FROM "issues")
);

-- Attach default, enforce NOT NULL, and add unique index
ALTER TABLE "issues"
    ALTER COLUMN "number" SET DEFAULT nextval('"issues_number_seq"'),
    ALTER COLUMN "number" SET NOT NULL;

CREATE UNIQUE INDEX "issues_number_key" ON "issues"("number");
