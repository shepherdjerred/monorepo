import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from "@typescript-eslint/utils";
import { checkExportNamedDeclaration } from "./no-re-exports/value-checks.js";

type Options = [
  { entryPoint?: boolean; allowExportAll?: boolean; aliases?: boolean }?,
];
type MessageIds =
  | "noExportAll"
  | "noExportNamed"
  | "noReExportImported"
  | "aliasNamespaceMember"
  | "aliasQualifiedType"
  | "aliasDestructure"
  | "aliasIdentityCall"
  | "aliasIdentityType"
  | "aliasEmptySubclass"
  | "passThroughWrapper";

type ManifestInfo = {
  entryPoints: ReadonlySet<string>;
  workspaceDeps: ReadonlySet<string>;
};
const pkgDirCache = new Map<string, string | null>();
const manifestCache = new Map<string, ManifestInfo | null>();

function findPkgDir(startDir: string): string | null {
  const hit = pkgDirCache.get(startDir);
  if (hit !== undefined) return hit;
  let dir = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(dir, "package.json"))) {
      pkgDirCache.set(startDir, dir);
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      pkgDirCache.set(startDir, null);
      return null;
    }
    dir = parent;
  }
}

function collectExports(val: unknown, pkgDir: string, out: Set<string>): void {
  if (typeof val === "string") {
    if (!val.includes("*")) out.add(path.resolve(pkgDir, val));
  } else if (Array.isArray(val)) {
    for (const item of val) collectExports(item, pkgDir, out);
  } else if (typeof val === "object" && val !== null) {
    for (const [, nested] of Object.entries(val))
      collectExports(nested, pkgDir, out);
  }
}

function readManifest(pkgDir: string): ManifestInfo | null {
  const cached = manifestCache.get(pkgDir);
  if (cached !== undefined) return cached;
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      readFileSync(path.join(pkgDir, "package.json"), "utf8"),
    );
  } catch {
    manifestCache.set(pkgDir, null);
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    manifestCache.set(pkgDir, null);
    return null;
  }
  const fields = new Map<string, unknown>(Object.entries(parsed));
  const entryPoints = new Set<string>();
  for (const key of ["main", "module", "types", "exports", "sourceEntryPoints"])
    collectExports(fields.get(key), pkgDir, entryPoints);
  const workspaceDeps = new Set<string>();
  for (const key of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const depMap = fields.get(key);
    if (typeof depMap !== "object" || depMap === null || Array.isArray(depMap))
      continue;
    for (const [dep, ver] of Object.entries(depMap)) {
      if (typeof ver === "string" && ver.startsWith("workspace:"))
        workspaceDeps.add(dep);
    }
  }
  const info: ManifestInfo = { entryPoints, workspaceDeps };
  manifestCache.set(pkgDir, info);
  return info;
}

function isFirstPartySource(
  source: string,
  workspaceDeps: ReadonlySet<string>,
): boolean {
  if (source.startsWith(".") || source.startsWith("#")) return true;
  if (source.startsWith("node:")) return false;
  if (source.startsWith("@")) {
    const [scope, name] = source.split("/");
    return (
      scope !== undefined &&
      name !== undefined &&
      workspaceDeps.has(`${scope}/${name}`)
    );
  }
  const slash = source.indexOf("/");
  return workspaceDeps.has(slash === -1 ? source : source.slice(0, slash));
}

function isIdentityFn(
  fn:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): boolean {
  if (fn.generator || fn.async || fn.params.length !== 1) return false;
  const param = fn.params[0];
  if (param?.type !== AST_NODE_TYPES.Identifier) return false;
  if (fn.body.type === AST_NODE_TYPES.Identifier)
    return fn.body.name === param.name;
  const stmt =
    fn.body.type === AST_NODE_TYPES.BlockStatement && fn.body.body.length === 1
      ? fn.body.body[0]
      : null;
  return (
    stmt?.type === AST_NODE_TYPES.ReturnStatement &&
    stmt.argument?.type === AST_NODE_TYPES.Identifier &&
    stmt.argument.name === param.name
  );
}

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/shepherdjerred/monorepo/tree/main/packages/oxlint-config/src/rules/${name}.ts`,
);

export const noReExports = createRule<Options, MessageIds>({
  name: "no-re-exports",
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow re-exporting from other modules outside declared package entry points, and disallow alias or pass-through wrapper workarounds everywhere.",
    },
    messages: {
      noExportAll:
        "Re-exports (export * from) are not allowed. Only export declarations from the same file. This ensures explicit exports and prevents accidental API surface expansion.",
      noExportNamed:
        "Re-exports (export { ... } from) are not allowed. Only export declarations from the same file. Import and re-declare if you need to expose external symbols.",
      noReExportImported:
        "Re-exports of imported identifiers (export type { ... }) are not allowed. Only export declarations from the same file. Import and re-declare if you need to expose external symbols.",
      aliasNamespaceMember:
        "Namespace member alias '{{name}}' re-exports from '{{source}}'. {{guidance}}",
      aliasQualifiedType:
        "Qualified type alias '{{name}}' re-exports from '{{source}}'. {{guidance}}",
      aliasDestructure:
        "Destructuring re-export binds {{count}} symbol(s) from '{{source}}'. {{guidance}}",
      aliasIdentityCall:
        "Identity call alias '{{name}}' re-exports from '{{source}}'. {{guidance}}",
      aliasIdentityType:
        "Identity type alias '{{name}}' re-exports from '{{source}}'. {{guidance}}",
      aliasEmptySubclass:
        "Empty subclass '{{name}}' re-exports from '{{source}}'. Re-export the original class; a subclass with an empty body is a second identity for the same error.",
      passThroughWrapper:
        "This function only forwards to '{{callee}}'; export or import that function directly.",
    },
    schema: [
      {
        type: "object",
        properties: {
          entryPoint: { type: "boolean" },
          allowExportAll: { type: "boolean" },
          aliases: { type: "boolean" },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [
      { entryPoint: false, allowExportAll: false, aliases: true },
    ],
  },
  create(context, [options]) {
    const filename = context.filename;
    const isAbs =
      filename.length > 0 &&
      filename !== "<input>" &&
      path.isAbsolute(filename);
    const pkgDir = isAbs ? findPkgDir(path.dirname(filename)) : null;
    const manifest = pkgDir === null ? null : readManifest(pkgDir);
    const workspaceDeps: ReadonlySet<string> =
      manifest?.workspaceDeps ?? new Set<string>();
    const isEntryPoint =
      options?.entryPoint === true ||
      (isAbs && manifest?.entryPoints.has(path.resolve(filename)) === true);
    const allowExportAll = options?.allowExportAll ?? false;
    const state = {
      isEntryPoint,
      detectAliases: options?.aliases ?? true,
      isFirstParty: (src: string) => isFirstPartySource(src, workspaceDeps),
      imports: new Map<
        string,
        {
          source: string;
          kind: "named" | "default" | "namespace";
          firstParty: boolean;
        }
      >(),
      localDeclarations: new Set<string>(),
      identityFunctions: new Set<string>(),
      nonExportedTypeAliases: new Map<
        string,
        TSESTree.TSTypeAliasDeclaration
      >(),
      report: (
        node: TSESTree.Node,
        messageId: MessageIds,
        data?: Record<string, string>,
      ) => {
        if (data === undefined) context.report({ node, messageId });
        else context.report({ node, messageId, data });
      },
      reportAlias: (
        node: TSESTree.Node,
        messageId: MessageIds,
        name: string,
        source: string,
      ) => {
        const guidance = isEntryPoint
          ? `Write \`export { ${name} } from "${source}"\`.`
          : `Delete this alias and import \`${name}\` from "${source}" where it is used.`;
        context.report({ node, messageId, data: { name, source, guidance } });
      },
    };
    const exportAllNodes: TSESTree.ExportAllDeclaration[] = [];
    const exportNamedNodes: TSESTree.ExportNamedDeclaration[] = [];

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        const firstParty = state.isFirstParty(source);
        for (const spec of node.specifiers) {
          const kind =
            spec.type === AST_NODE_TYPES.ImportNamespaceSpecifier
              ? "namespace"
              : spec.type === AST_NODE_TYPES.ImportDefaultSpecifier
                ? "default"
                : "named";
          state.imports.set(spec.local.name, { source, kind, firstParty });
        }
      },
      FunctionDeclaration(node) {
        if (node.id === null) return;
        state.localDeclarations.add(node.id.name);
        if (node.parent.type === AST_NODE_TYPES.Program && isIdentityFn(node))
          state.identityFunctions.add(node.id.name);
      },
      ClassDeclaration(node) {
        if (node.id !== null) state.localDeclarations.add(node.id.name);
      },
      TSInterfaceDeclaration(node) {
        state.localDeclarations.add(node.id.name);
      },
      TSTypeAliasDeclaration(node) {
        state.localDeclarations.add(node.id.name);
        if (node.parent.type === AST_NODE_TYPES.Program)
          state.nonExportedTypeAliases.set(node.id.name, node);
      },
      VariableDeclarator(node) {
        if (node.id.type !== AST_NODE_TYPES.Identifier) return;
        state.localDeclarations.add(node.id.name);
        if (
          node.parent.parent.type === AST_NODE_TYPES.Program &&
          node.init !== null &&
          (node.init.type === AST_NODE_TYPES.ArrowFunctionExpression ||
            node.init.type === AST_NODE_TYPES.FunctionExpression) &&
          isIdentityFn(node.init)
        ) {
          state.identityFunctions.add(node.id.name);
        }
      },
      ExportAllDeclaration(node) {
        exportAllNodes.push(node);
      },
      ExportNamedDeclaration(node) {
        exportNamedNodes.push(node);
      },
      "Program:exit"() {
        for (const node of exportAllNodes) {
          if (!(isEntryPoint && allowExportAll))
            context.report({ node, messageId: "noExportAll" });
        }
        for (const node of exportNamedNodes)
          checkExportNamedDeclaration(state, node);
      },
    };
  },
});
