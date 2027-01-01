import type { Prisma } from "#generated/prisma/client.ts";
import type { ListFindingsFilter } from "#infrastructure/repository.ts";
export function findingsWhere(
  filter: ListFindingsFilter,
): Prisma.FindingWhereInput {
  const search = filter.search?.trim();
  return {
    ...(filter.includeArchived === true
      ? {}
      : {
          AND: [
            {
              OR: [
                { fingerprint: null },
                {
                  NOT: [
                    { fingerprint: { startsWith: "trivy:img:" } },
                    { fingerprint: { startsWith: "trivy:fs:" } },
                  ],
                },
              ],
            },
          ],
        }),
    ...(filter.reassessmentRequested === undefined
      ? {}
      : { reassessmentRequested: filter.reassessmentRequested }),
    ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
    ...(filter.submoduleId === undefined
      ? {}
      : { submoduleId: filter.submoduleId }),
    ...(filter.statuses === undefined
      ? {}
      : { status: { in: [...filter.statuses] } }),
    ...(filter.severities === undefined
      ? {}
      : { severity: { in: [...filter.severities] } }),
    ...(filter.category === undefined
      ? {}
      : { category: { equals: filter.category, mode: "insensitive" } }),
    ...(search === undefined || search === ""
      ? {}
      : {
          OR: [
            { title: { contains: search, mode: "insensitive" } },
            { category: { contains: search, mode: "insensitive" } },
            { description: { contains: search, mode: "insensitive" } },
            { cwe: { contains: search, mode: "insensitive" } },
          ],
        }),
  };
}
