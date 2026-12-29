/**
 * Git 2.39 exits 128 even with --verify --quiet when HEAD has no
 * configured upstream. Confirm that case independently of localized stderr.
 * @param {(...args: string[]) => Promise<{code: number, stdout: string}>} git
 * @param {{code: number, stdout: string}} result
 */
export async function usableRefs(git, result) {
  if (result.code === 0 || result.code === 1) return true;
  if (result.code !== 128) return false;
  const lines = result.stdout.trimEnd().split(/\r?\n/);
  const [top, repo, head] = lines;
  if (!top || !repo || !head || lines.length !== 3) return false;
  if (head === "HEAD") {
    const symbolic = await git("symbolic-ref", "--quiet", "HEAD");
    return symbolic.code === 1;
  }
  if (!head.startsWith("refs/heads/")) return false;
  const branch = await git(
    "for-each-ref",
    "--count=1",
    "--format=%(refname)%09%(upstream)",
    head,
  );
  return (
    branch.code === 0 && branch.stdout.replace(/\r?\n$/, "") === `${head}\t`
  );
}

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
