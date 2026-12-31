import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}/rule.ts`,
);

const EXEMPT_PACKAGE_RE =
  /(?:^|\/)packages\/(?:ops-model|homelab|homelab-cdktn|config|sjer\.red|docs|landing-pages|stocks-sjer-red|ts-mc-docs|glitter-boys|cooklang-rich-preview|cross-compilers-site|webring|dotfiles)\//u;

const EXEMPT_PATH_RE =
  /(?:^|\/)(?:scripts|ci|config|test|tests|testing|integration|__tests__|fixtures|__fixtures__|test-fixtures|e2e)\/|(?:^|\/)(?:config|env|fixtures)\.[cm]?[jt]sx?$|\.(?:test|spec|test-fixtures|config)\.[cm]?[jt]sx?$/u;

const INFRA_HOST_PATTERNS: readonly RegExp[] = [
  /(?:^|[^a-z0-9-])((?:[a-z0-9-]+\.)*tailnet-1a49\.ts\.net)(?=$|[^a-z0-9-])/iu,
  /([a-z0-9.-]*\.svc\.cluster\.local)(?=$|[^a-z0-9-])/iu,
  /(?:https?:\/\/|wss?:\/\/|\/\/)(?:[^\s/@]+@)?((?:[a-z0-9-]+\.)*sjer\.red)(?=$|[^a-z0-9.-])/iu,
  /(?:^|[^\w@-])((?:[a-z0-9-]+\.)+sjer\.red)(?=$|[^a-z0-9-])/iu,
  /^(\.sjer\.red)(?=$|[^a-z0-9-])/iu,
  /^(sjer\.red)$/iu,
];

function isExemptPath(filename: string): boolean {
  const normalized = filename.replaceAll("\\", "/");
  return EXEMPT_PACKAGE_RE.test(normalized) || EXEMPT_PATH_RE.test(normalized);
}

function isModuleSpecifier(node: TSESTree.Literal): boolean {
  const { parent } = node;
  return (
    (parent.type === AST_NODE_TYPES.ImportDeclaration ||
      parent.type === AST_NODE_TYPES.ExportNamedDeclaration ||
      parent.type === AST_NODE_TYPES.ExportAllDeclaration) &&
    parent.source === node
  );
}

function findHardcodedInfraHost(text: string): string | null {
  for (const pattern of INFRA_HOST_PATTERNS) {
    const match = pattern.exec(text);
    if (match !== null) {
      return (match[1] ?? match[0]).replace(/^[^a-z0-9.]+/iu, "");
    }
  }
  return null;
}

function joinTemplateQuasis(
  quasis: readonly TSESTree.TemplateElement[],
): string {
  const parts = quasis.map((q) => q.value.cooked ?? q.value.raw);
  let result = parts[0] ?? "";
  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1] ?? "";
    const next = parts[i] ?? "";
    const placeholder =
      /^[.@a-z0-9-]/iu.test(next) || !/[a-z0-9]$/iu.test(prev) ? "x" : "~";
    result += placeholder + next;
  }
  return result;
}

export const noHardcodedInfraHosts = createRule({
  name: "no-hardcoded-infra-hosts",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow hardcoded production and cluster infrastructure hostnames (`tailnet-1a49.ts.net`, `.svc.cluster.local`, `sjer.red`) in application code; read service URLs from `@shepherdjerred/ops-model` or typed config instead.",
    },
    messages: {
      hardcodedHost:
        "Avoid hardcoding infrastructure host `{{host}}` in application code; read service URLs from `@shepherdjerred/ops-model` or typed config instead.",
    },
    schema: [],
    defaultOptions: [],
  },
  create(context) {
    if (isExemptPath(context.filename)) return {};
    return {
      Literal(node: TSESTree.Literal) {
        if (typeof node.value !== "string") return;
        if (isModuleSpecifier(node)) return;
        const host = findHardcodedInfraHost(node.value);
        if (host !== null) {
          context.report({
            node,
            messageId: "hardcodedHost",
            data: { host },
          });
        }
      },
      TemplateLiteral(node: TSESTree.TemplateLiteral) {
        const text = joinTemplateQuasis(node.quasis);
        const host = findHardcodedInfraHost(text);
        if (host !== null) {
          context.report({
            node,
            messageId: "hardcodedHost",
            data: { host },
          });
        }
      },
    };
  },
});
