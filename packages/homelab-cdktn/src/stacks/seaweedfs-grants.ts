import type { Construct } from "constructs";
import { S3BucketPolicy } from "#generated/providers/aws/s3-bucket-policy/index.ts";
import type { S3Bucket } from "#generated/providers/aws/s3-bucket/index.ts";

/**
 * Let CI upload Test Engine run artifacts.
 *
 * CI uploads with the `SEAWEEDFS_HANDOFF_*` credential, whose identity
 * SeaweedFS reads from 1Password with access to `ci-handoff` only. This bucket
 * policy adds the one operation the uploader performs
 * (`scripts/lib/ci/test-engine-s3.ts`: single-part PUTs under `runs/`).
 *
 * SeaweedFS falls back to an identity's own actions when no statement matches,
 * so an Allow-only policy takes access from nobody; a Deny here would. Nothing
 * checks the identity name: if it is renamed, the grant is lost and uploads
 * fail with HTTP 403.
 */
export function grantCiTestEngineUploads(
  scope: Construct,
  bucket: S3Bucket,
): void {
  const policy = new S3BucketPolicy(scope, "test_engine_policy", {
    bucket: bucket.id,
    policy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "CiHandoffUploadsRuns",
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::000000000000:user/ci-handoff" },
          Action: "s3:PutObject",
          Resource: "arn:aws:s3:::test-engine/runs/*",
        },
      ],
    }),
  });
  policy.overrideLogicalId("test_engine");
}
