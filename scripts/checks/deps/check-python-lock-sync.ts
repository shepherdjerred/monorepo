const requirementsPath = "scripts/python-dev-requirements.txt";
export const pythonLockPath = "scripts/python-dev-requirements.lock.txt";

// PyPI normalizes runs of dots, underscores and hyphens to a single hyphen.
function normalize(name: string): string {
  return name.toLowerCase().replaceAll(/[-_.]+/gu, "-");
}

function parseRequirements(requirements: string) {
  const problems: string[] = [];
  const direct = new Map<string, string>();
  for (const line of requirements.split("\n")) {
    const pin = line.trim();
    if (!pin || pin.startsWith("#")) continue;
    const match = /^([\w.-]+)==([\w.+!-]+)$/u.exec(pin);
    if (match?.[1] === undefined || match[2] === undefined) {
      problems.push(`Expected an exact Python pin, found ${pin}`);
      continue;
    }
    const name = normalize(match[1]);
    if (direct.has(name)) problems.push(`Duplicate requirement for ${name}`);
    direct.set(name, match[2]);
  }
  return { direct, problems };
}

export function pythonLockViolations(
  requirements: string,
  lock: string,
): string[] {
  const { direct, problems } = parseRequirements(requirements);
  // uv emits package headers, indented hashes and provenance comments.
  // A platform-specific transitive pin cannot satisfy an unconditional input.
  const seen = new Set<string>();
  let current: string | undefined;
  for (const line of lock.split("\n")) {
    if (
      current !== undefined &&
      !direct.has(current) &&
      /^\s*#\s+(?:via\s+)?-r\s+/u.test(line)
    ) {
      problems.push(`${current} is still locked as a direct dependency`);
    }
    const match = /^([\w.-]+)==([^\s;]+)\s*(;?)/u.exec(line);
    if (match?.[1] === undefined) continue;
    current = normalize(match[1]);
    const version = direct.get(current);
    if (version === undefined) continue;
    if (seen.has(current)) problems.push(`Duplicate lock entry for ${current}`);
    seen.add(current);
    if (match[2] !== version || match[3] === ";") {
      problems.push(
        `Expected ${current}==${version} on all platforms, found ${line.trim()}`,
      );
    }
  }
  for (const name of direct.keys()) {
    if (!seen.has(name)) problems.push(`Missing lock entry for ${name}`);
  }
  return problems;
}

export async function checkPythonLockSync(): Promise<void> {
  const root = `${import.meta.dir}/../../..`;
  const [requirements, lock] = await Promise.all([
    Bun.file(`${root}/${requirementsPath}`).text(),
    Bun.file(`${root}/${pythonLockPath}`).text(),
  ]);
  const problems = pythonLockViolations(requirements, lock);
  if (problems.length > 0) {
    throw new Error(
      [
        `${pythonLockPath} is out of sync with ${requirementsPath}`,
        ...problems,
        `Run uv pip compile --generate-hashes --universal --python-version 3.12 ${requirementsPath} -o ${pythonLockPath}`,
      ].join("\n"),
    );
  }
}

if (import.meta.main) await checkPythonLockSync();
