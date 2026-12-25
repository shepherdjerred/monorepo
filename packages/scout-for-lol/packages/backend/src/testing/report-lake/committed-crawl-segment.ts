import {
  GetObjectCommand,
  type S3ClientResolvedConfig,
  type ServiceInputTypes,
  type ServiceOutputTypes,
} from "@aws-sdk/client-s3";
import type { AwsStub } from "aws-sdk-client-mock";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import type { EncodedSegment } from "#src/league/crawl/crawl-segment.ts";

/** Records a crawl segment as committed and serves its bytes from the mock. */
export async function commitCrawlSegment(
  prisma: UnscopedPrismaClient,
  s3: AwsStub<ServiceInputTypes, ServiceOutputTypes, S3ClientResolvedConfig>,
  segment: EncodedSegment,
): Promise<void> {
  await prisma.crawlSegment.create({
    data: {
      sha256: segment.sha256,
      objectKey: segment.objectKey,
      route: "na1",
      dt: segment.dt,
      matchCount: 1,
      bytes: segment.bytes.length,
    },
  });
  s3.on(GetObjectCommand, { Key: segment.objectKey }).callsFake(() => ({
    Body: { transformToByteArray: () => Promise.resolve(segment.bytes) },
    $metadata: {},
  }));
}
