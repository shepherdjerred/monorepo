/**
 * Compare the exact refs returned by rev-parse, even if HEAD has since moved.
 * @param {(...args: string[]) => Promise<{code: number, stdout: string}>} git
 * @param {string} head
 * @param {string} upstream
 */
export async function divergence(git, head, upstream) {
  const result = await git(
    "rev-list",
    "--left-right",
    "--count",
    `${head}...${upstream}`,
    "--",
  );
  const pair = result.stdout.trim();
  if (result.code !== 0 || !/^\d+\s+\d+$/.test(pair))
    throw new Error("Could not count upstream commits");
  return pair.split(/\s+/).map(Number);
}
