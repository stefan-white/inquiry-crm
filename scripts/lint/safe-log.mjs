export const safeLog = {
  meta: { type: "problem", schema: [], messages: { private: "Log only static messages or errorCategory(error); keep customer content and raw errors private." } },
  create(context) {
    let categoryImported = false;
    return {
      Identifier(node) {
        if (node.name === "console" && !(node.parent.type === "MemberExpression" && node.parent.object === node &&
            node.parent.parent.type === "CallExpression" && node.parent.parent.callee === node.parent))
          context.report({ node, messageId: "private" });
      },
      Program(node) {
        categoryImported = node.body.some(statement => statement.type === "ImportDeclaration" &&
          statement.source.value === "@/lib/safe-log" && statement.specifiers.some(item => item.type === "ImportSpecifier" &&
            item.imported.name === "errorCategory" && item.local.name === "errorCategory"));
      },
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression" || node.callee.object.type !== "Identifier" ||
            node.callee.object.name !== "console") return;
        const safe = node.arguments.every(argument => argument.type === "Literal" ||
          (categoryImported && argument.type === "CallExpression" && argument.callee.type === "Identifier" &&
            argument.callee.name === "errorCategory" && argument.arguments.length === 1));
        if (!safe) context.report({ node, messageId: "private" });
      },
    };
  },
};
