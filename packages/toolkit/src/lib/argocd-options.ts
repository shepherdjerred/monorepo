/** ArgoCD uses go-shellquote: quotes/escapes, no expansion or shell operators. */
function splitOptions(input: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  const fragments = /[ \n\t]+|'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^ \n\t'"\\]+/gsuy;
  while (fragments.lastIndex < input.length) {
    const match = fragments.exec(input);
    if (match === null)
      throw new Error("toolkit: malformed ARGOCD_OPTS quoting");
    const fragment = match[0];
    if (/^[ \n\t]/u.test(fragment)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (fragment !== "\\\n") {
      word = (word ?? "") + unquoteFragment(fragment);
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}

function unquoteFragment(fragment: string): string {
  if (fragment.startsWith("'")) return fragment.slice(1, -1);
  if (fragment.startsWith('"')) {
    return fragment
      .slice(1, -1)
      .replaceAll(/\\([$`"\n\\])/gu, (_match, character: string) =>
        character === "\n" ? "" : character,
      );
  }
  return fragment.startsWith("\\") ? fragment.slice(1) : fragment;
}

export function protectArgoTokenDefault(options: string): string {
  if (
    splitOptions(options).some(
      (word) => word === "--auth-token" || word.startsWith("--auth-token="),
    )
  ) {
    throw new Error(
      "toolkit: ARGOCD_OPTS must not set --auth-token because ArgoCD prints it in help; use ARGOCD_AUTH_TOKEN instead",
    );
  }
  // Empty native flag default; API authentication still reads the environment.
  return `--auth-token "" ${options}`.trimEnd();
}

/**
 * Help renders every token it was given, including a token passed as a flag
 * or read back from the config file that flag selected. Drop both before the
 * payload boundary. Tokens after `--` are positional and are left untouched.
 */
export function withoutHelpCredentials(args: readonly string[]): string[] {
  const boundary = args.indexOf("--");
  const head = boundary === -1 ? args : args.slice(0, boundary);
  const tail = boundary === -1 ? [] : args.slice(boundary);
  const kept: string[] = [];
  for (let index = 0; index < head.length; index += 1) {
    const argument = head[index];
    if (argument === undefined) continue;
    if (argument === "--auth-token" || argument === "--config") {
      index += 1;
      continue;
    }
    if (
      argument.startsWith("--auth-token=") ||
      argument.startsWith("--config=")
    ) {
      continue;
    }
    kept.push(argument);
  }
  return [...kept, ...tail];
}
