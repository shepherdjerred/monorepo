-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "actors" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "metadata" JSONB,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seen_count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "actors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "repo_url" TEXT,
    "default_branch" TEXT NOT NULL DEFAULT 'main',
    "description" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "submodules" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "exposure" TEXT NOT NULL DEFAULT 'unknown',
    "path_globs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "submodules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_points" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "submodule_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "lane" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "file_path" TEXT NOT NULL,
    "symbol" TEXT,
    "line_start" INTEGER,
    "line_end" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'unverified',
    "verified_commit" TEXT,
    "verified_at" TIMESTAMPTZ(6),
    "verified_by_actor_id" UUID,
    "notes" TEXT NOT NULL DEFAULT '',
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_connections" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "from_point_id" UUID NOT NULL,
    "to_point_id" UUID NOT NULL,
    "relation" TEXT NOT NULL DEFAULT 'flows_to',
    "note" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "point_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scans" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'custom',
    "title" TEXT NOT NULL,
    "commit" TEXT,
    "pr_number" INTEGER,
    "scope" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "stats" JSONB,
    "actor_id" UUID,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "findings" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "project_id" UUID NOT NULL,
    "submodule_id" UUID,
    "scan_id" UUID,
    "fingerprint" TEXT,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "cwe" TEXT,
    "impact" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "reproduction" TEXT NOT NULL DEFAULT '',
    "reproduction_status" TEXT NOT NULL DEFAULT 'none',
    "status" TEXT NOT NULL DEFAULT 'open',
    "commit" TEXT,
    "tracker_issue_key" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "created_by_actor_id" UUID,
    "updated_by_actor_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finding_points" (
    "finding_id" UUID NOT NULL,
    "point_id" UUID NOT NULL,

    CONSTRAINT "finding_points_pkey" PRIMARY KEY ("finding_id","point_id")
);

-- CreateTable
CREATE TABLE "learnings" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "submodule_id" UUID,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "actor_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learnings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "actors_key_key" ON "actors"("key");

-- CreateIndex
CREATE UNIQUE INDEX "projects_slug_key" ON "projects"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "submodules_project_id_slug_key" ON "submodules"("project_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "security_points_project_id_key_key" ON "security_points"("project_id", "key");

-- CreateIndex
CREATE INDEX "security_points_project_id_submodule_id_lane_idx" ON "security_points"("project_id", "submodule_id", "lane");

-- CreateIndex
CREATE INDEX "security_points_project_id_status_idx" ON "security_points"("project_id", "status");

-- CreateIndex
CREATE INDEX "security_points_project_id_file_path_idx" ON "security_points"("project_id", "file_path");

-- CreateIndex
CREATE UNIQUE INDEX "point_connections_from_point_id_to_point_id_relation_key" ON "point_connections"("from_point_id", "to_point_id", "relation");

-- CreateIndex
CREATE INDEX "scans_project_id_created_at_idx" ON "scans"("project_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "findings_number_key" ON "findings"("number");

-- CreateIndex
CREATE UNIQUE INDEX "findings_project_id_fingerprint_key" ON "findings"("project_id", "fingerprint");

-- CreateIndex
CREATE INDEX "findings_project_id_status_severity_idx" ON "findings"("project_id", "status", "severity");

-- CreateIndex
CREATE INDEX "learnings_project_id_submodule_id_idx" ON "learnings"("project_id", "submodule_id");

-- AddForeignKey
ALTER TABLE "submodules" ADD CONSTRAINT "submodules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_points" ADD CONSTRAINT "security_points_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_points" ADD CONSTRAINT "security_points_submodule_id_fkey" FOREIGN KEY ("submodule_id") REFERENCES "submodules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_points" ADD CONSTRAINT "security_points_verified_by_actor_id_fkey" FOREIGN KEY ("verified_by_actor_id") REFERENCES "actors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_connections" ADD CONSTRAINT "point_connections_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_connections" ADD CONSTRAINT "point_connections_from_point_id_fkey" FOREIGN KEY ("from_point_id") REFERENCES "security_points"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_connections" ADD CONSTRAINT "point_connections_to_point_id_fkey" FOREIGN KEY ("to_point_id") REFERENCES "security_points"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scans" ADD CONSTRAINT "scans_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scans" ADD CONSTRAINT "scans_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "actors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_submodule_id_fkey" FOREIGN KEY ("submodule_id") REFERENCES "submodules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_scan_id_fkey" FOREIGN KEY ("scan_id") REFERENCES "scans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_created_by_actor_id_fkey" FOREIGN KEY ("created_by_actor_id") REFERENCES "actors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_updated_by_actor_id_fkey" FOREIGN KEY ("updated_by_actor_id") REFERENCES "actors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finding_points" ADD CONSTRAINT "finding_points_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "findings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finding_points" ADD CONSTRAINT "finding_points_point_id_fkey" FOREIGN KEY ("point_id") REFERENCES "security_points"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learnings" ADD CONSTRAINT "learnings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learnings" ADD CONSTRAINT "learnings_submodule_id_fkey" FOREIGN KEY ("submodule_id") REFERENCES "submodules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learnings" ADD CONSTRAINT "learnings_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "actors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
