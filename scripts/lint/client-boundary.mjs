import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const protectedModules = /^(?:src\/lib\/(?:ai-model|prisma|runtime-env|crypto|customer-mail\/store|imap\/client)\.ts|src\/generated\/prisma\/)/;
const protectedPackages = /^(?:node:(?:fs|sqlite|child_process|net|tls|private-env)|(?:fs|child_process|net|tls)(?:\/|$)|mysql2(?:\/|$)|mariadb$|imapflow$|@prisma\/|<computed-import>)/;

function importsOf(file) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const imports = [];
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && node.expression.getText(source) === "process" && node.name.text === "env" &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node &&
          (node.parent.name.text.startsWith("NEXT_PUBLIC_") || node.parent.name.text === "NODE_ENV")))
      imports.push("node:private-env");
    if (ts.isElementAccessExpression(node) && node.expression.getText(source) === "process" &&
        (ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === "env"))
      imports.push("node:private-env");
    if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText(source) === "process" && node.expression.name.text === "env" &&
        !node.name.text.startsWith("NEXT_PUBLIC_") && node.name.text !== "NODE_ENV") imports.push("node:private-env");
    if (ts.isElementAccessExpression(node) && node.expression.getText(source) === "process.env")
      imports.push("node:private-env");
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typeOnly = clause?.isTypeOnly || (named && ts.isNamedImports(named) &&
        !clause.name && named.elements.length > 0 && named.elements.every(element => element.isTypeOnly));
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier) {
      const typeOnly = node.exportClause && ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length > 0 && node.exportClause.elements.every(element => element.isTypeOnly);
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
       (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments.length === 1) {
      imports.push(ts.isStringLiteral(node.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(node.arguments[0])
        ? node.arguments[0].text : "<computed-import>");
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

export function serverDependency(file, root, visited = new Set()) {
  if (visited.has(file)) return null;
  visited.add(file);
  const relative = path.relative(root, file).split(path.sep).join("/");
  if (protectedModules.test(relative)) return [relative];
  for (const specifier of importsOf(file)) {
    if (protectedPackages.test(specifier)) return [relative, specifier];
    if (!specifier.startsWith("@/") && !specifier.startsWith(".")) continue;
    const target = ts.resolveModuleName(specifier, file, {
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      baseUrl: root,
      paths: { "@/*": ["src/*"] },
      allowJs: true,
    }, ts.sys).resolvedModule?.resolvedFileName;
    if (!target || !target.startsWith(root + path.sep)) continue;
    const found = serverDependency(target, root, visited);
    if (found) return [relative, ...found];
  }
  return null;
}

export const clientBoundary = {
  meta: {
    type: "problem",
    schema: [],
    messages: { server: "Client code reaches a private server module: {{chain}}" },
  },
  create(context) {
    return {
      Program(node) {
        if (!node.body.some(statement => statement.type === "ExpressionStatement" && statement.directive === "use client")) return;
        const chain = serverDependency(context.filename, context.cwd);
        if (chain) context.report({ node, messageId: "server", data: { chain: chain.join(" -> ") } });
      },
    };
  },
};
