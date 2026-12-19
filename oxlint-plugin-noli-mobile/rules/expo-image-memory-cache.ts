import { defineRule, type ESTree } from "@oxlint/plugins";

const ELEMENT_MESSAGE =
  'Give every expo-image element cachePolicy="memory", after any spread: its default and "disk" policies keep images on disk, outside the purged cache (section 9.3 of .noli-port/PORT-PLAN.md).';
const CALL_MESSAGE =
  'expo-image\'s prefetch must pass "memory", and loadAsync and writeToCacheAsync go through its disk cache: keep images in memory or in the purged cache directory (section 9.3 of .noli-port/PORT-PLAN.md).';

const LOAD_MESSAGE =
  "Import expo-image statically, so this rule can see how it caches; a file that must load it lazily disables the rule with its reason (section 9.3 of .noli-port/PORT-PLAN.md).";

const DISK_CALLS = new Set(["loadAsync", "writeToCacheAsync"]);

function namesExpoImage(node: ESTree.Node | null | undefined): boolean {
  return node?.type === "Literal" && node.value === "expo-image";
}

/** Whether options, read in property order as a spread would apply them, end on "memory". */
function endsOnMemory(options: ESTree.Node | undefined): boolean {
  if (isMemoryLiteral(options)) return true;
  if (options?.type !== "ObjectExpression") return false;
  let memory = false;
  for (const property of options.properties) {
    if (property.type === "SpreadElement") memory = false;
    else if (
      !property.computed &&
      ((property.key.type === "Identifier" && property.key.name === "cachePolicy") ||
        (property.key.type === "Literal" && property.key.value === "cachePolicy"))
    )
      memory = isMemoryLiteral(property.value as ESTree.Node);
  }
  return memory;
}

function isMemoryLiteral(node: ESTree.Node | null | undefined): boolean {
  if (!node) return false;
  if (node.type === "Literal") return node.value === "memory";
  if (node.type === "JSXExpressionContainer")
    return isMemoryLiteral(node.expression as ESTree.Node);
  return false;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require expo-image to cache in memory only, so no image reaches its disk cache outside the purged cache directory.",
    },
  },
  create(context) {
    // Local names bound to expo-image's Image (and ImageBackground) in this file.
    const images = new Set<string>();
    return {
      ImportDeclaration(node) {
        if (node.source.value !== "expo-image") return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            context.report({ node: specifier, message: ELEMENT_MESSAGE });
            continue;
          }
          if (specifier.type !== "ImportSpecifier" || node.importKind === "type") continue;
          if (specifier.importKind === "type") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (imported === "Image" || imported === "ImageBackground")
            images.add(specifier.local.name);
        }
      },
      ImportExpression(node) {
        if (namesExpoImage(node.source as ESTree.Node))
          context.report({ node, message: LOAD_MESSAGE });
      },
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || !images.has(node.name.name)) return;
        let memory = false;
        for (const attribute of node.attributes) {
          if (attribute.type === "JSXSpreadAttribute") {
            memory = false;
            continue;
          }
          if (attribute.name.type === "JSXIdentifier" && attribute.name.name === "cachePolicy") {
            memory = isMemoryLiteral(attribute.value as ESTree.Node | null);
          }
        }
        if (!memory) context.report({ node, message: ELEMENT_MESSAGE });
      },
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type === "Identifier" &&
          callee.name === "require" &&
          namesExpoImage(node.arguments[0] as ESTree.Node | undefined)
        ) {
          context.report({ node, message: LOAD_MESSAGE });
          return;
        }
        if (
          callee.type !== "MemberExpression" ||
          callee.object.type !== "Identifier" ||
          !images.has(callee.object.name) ||
          callee.property.type !== "Identifier"
        )
          return;
        const method = callee.property.name;
        if (DISK_CALLS.has(method)) {
          context.report({ node, message: CALL_MESSAGE });
          return;
        }
        if (method !== "prefetch") return;
        if (!endsOnMemory(node.arguments[1] as ESTree.Node | undefined))
          context.report({ node, message: CALL_MESSAGE });
      },
    };
  },
});
