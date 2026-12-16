-- CreateEnum
CREATE TYPE "flag_audit_action" AS ENUM ('create', 'update', 'retire');

-- CreateEnum
CREATE TYPE "flags_actor_kind" AS ENUM ('human', 'machine', 'system');

-- CreateTable
CREATE TABLE "deployment" (
    "id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,

    CONSTRAINT "deployment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flag" (
    "deployment_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "body" TEXT NOT NULL,

    CONSTRAINT "flag_pkey" PRIMARY KEY ("deployment_id","key")
);

-- CreateTable
-- No foreign key to `flag`: retire deletes the flag row and keeps its audit history.
CREATE TABLE "flag_audit" (
    "id" SERIAL NOT NULL,
    "at" BIGINT NOT NULL,
    "deployment_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "action" "flag_audit_action" NOT NULL,
    "actor_kind" "flags_actor_kind" NOT NULL,
    "actor_id" TEXT NOT NULL,
    "revision_after" INTEGER NOT NULL,
    "before_body" TEXT,
    "after_body" TEXT,

    CONSTRAINT "flag_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_meta" (
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "store_meta_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE INDEX "flag_audit_key" ON "flag_audit"("deployment_id", "key", "id");

-- AddForeignKey
ALTER TABLE "flag" ADD CONSTRAINT "flag_deployment_id_fkey" FOREIGN KEY ("deployment_id") REFERENCES "deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flag_audit" ADD CONSTRAINT "flag_audit_deployment_id_fkey" FOREIGN KEY ("deployment_id") REFERENCES "deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
