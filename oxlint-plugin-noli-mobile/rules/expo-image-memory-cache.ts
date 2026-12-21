import { defineRule, type ESTree, type Scope, type Variable } from "@oxlint/plugins";

const ELEMENT_MESSAGE =
  'Give every expo-image element cachePolicy="memory", after any spread: its default and "disk" policies keep images on disk, outside the purged cache (section 9.3 of .noli-port/PORT-PLAN.md).';
const CALL_MESSAGE =
  'expo-image\'s prefetch must pass "memory", and loadAsync and writeToCacheAsync go through its disk cache: keep images in memory or in the purged cache directory (section 9.3 of .noli-port/PORT-PLAN.md).';

const SPREAD_MESSAGE =
  "Pass expo-image's props one by one: a spread can carry a cachePolicy or a placeholder that keeps images on disk (section 9.3 of .noli-port/PORT-PLAN.md).";
const PLACEHOLDER_MESSAGE =
  "expo-image caches a placeholder on disk whatever the cachePolicy: draw it as its own memory-only Image behind this one (section 9.3 of .noli-port/PORT-PLAN.md).";
const LOAD_MESSAGE =
  "Import expo-image statically, so this rule can see how it caches; a file that must load it lazily disables the rule with its reason (section 9.3 of .noli-port/PORT-PLAN.md).";

const ALIAS_MESSAGE =
  "Use expo-image's Image only as a JSX element or for its static calls: an alias, a wrapper such as createAnimatedComponent or styled, or a re-export hides its cachePolicy from this rule (section 9.3 of .noli-port/PORT-PLAN.md).";

const COMPUTED_MESSAGE =
  "Name expo-image's Image methods directly (`Image.prefetch`), not by a computed key: this rule can't tell which method a computed key reaches (section 9.3 of .noli-port/PORT-PLAN.md).";

const DISK_CALLS = new Set(["loadAsync", "writeToCacheAsync"]);

/** Whether this Identifier names something else, or the binding as a type, not a value use of it. */
function isNameOrType(node: ESTree.Node, parent: ESTree.Node): boolean {
  switch (parent.type) {
    case "ImportSpecifier":
    case "TSTypeReference":
    case "TSTypeQuery":
    case "TSQualifiedName":
      return true;
    case "MemberExpression":
      // `Image.prefetch(…)`, checked as a member below, or `other.Image`.
      return parent.object === node || (parent.property === node && !parent.computed);
    case "ExportSpecifier":
      // `export { Image }` is checked by its local name; `export { Foo as Image }` names it.
      return parent.exported === node && parent.local !== node;
    case "Property":
      // A shorthand's key; its value, a separate node, is the use.
      return parent.key === node && !parent.computed;
    case "MethodDefinition":
    case "PropertyDefinition":
    case "TSPropertySignature":
      return parent.key === node && !parent.computed;
    default:
      return false;
  }
}
// useImage loads through the disk cache, and a re-export hides the bindings this rule tracks.
const DISK_IMPORTS = new Set(["useImage"]);

function namesExpoImage(node: ESTree.Node | null | undefined): boolean {
  return node?.type === "Literal" && node.value === "expo-image";
}

/** Whether options, read in property order as a spread would apply them, end on "memory". */
function endsOnMemory(options: ESTree.Node | undefined): boolean {
  if (isMemoryLiteral(options)) return true;
  if (options?.type !== "ObjectExpression") return false;
  let memory = false;
  for (const property of options.properties) {
    if (property.type === "SpreadElement") {
      memory = false;
      continue;
    }
    const key = property.key;
    const named =
      (!property.computed && key.type === "Identifier" && key.name === "cachePolicy") ||
      (key.type === "Literal" && key.value === "cachePolicy");
    // A computed key may name cachePolicy, so it overrides until a later "memory".
    if (named) memory = isMemoryLiteral(property.value as ESTree.Node);
    else if (property.computed && key.type !== "Literal") memory = false;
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
    const { sourceCode } = context;
    // Whether this identifier refers to an expo-image import, as scope analysis resolved it: a
    // parameter or local of the same name is something else.
    const importsExpoImage = (identifier: ESTree.Node): boolean => {
      let variable: Variable | null = null;
      for (let scope: Scope | null = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const reference = scope.references.find((entry) => entry.identifier === identifier);
        if (reference) {
          variable = reference.resolved;
          break;
        }
      }
      const definition = variable?.defs[0];
      return (
        definition?.type === "ImportBinding" &&
        definition.parent?.type === "ImportDeclaration" &&
        definition.parent.source.value === "expo-image"
      );
    };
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
          else if (DISK_IMPORTS.has(imported))
            context.report({ node: specifier, message: CALL_MESSAGE });
        }
      },
      Identifier(node) {
        if (!images.has(node.name)) return;
        const parent = (node as ESTree.Node & { parent?: ESTree.Node }).parent;
        if (!parent || isNameOrType(node, parent)) return;
        if (
          parent.type === "ExportSpecifier" &&
          (parent.exportKind === "type" ||
            (parent.parent as (ESTree.Node & { exportKind?: string }) | undefined)?.exportKind ===
              "type")
        )
          return;
        if (importsExpoImage(node)) context.report({ node, message: ALIAS_MESSAGE });
      },
      MemberExpression(node) {
        if (node.object.type !== "Identifier" || !images.has(node.object.name)) return;
        if (!importsExpoImage(node.object)) return;
        // `Image["loadAsync"]` can't be read for its method; a disk method or prefetch taken without
        // being called here (`const load = Image.loadAsync`) is called where this rule can't see.
        if (node.computed) {
          context.report({ node, message: COMPUTED_MESSAGE });
          return;
        }
        if (node.property.type !== "Identifier") return;
        const method = node.property.name;
        if (!DISK_CALLS.has(method) && method !== "prefetch") return;
        const parent = (node as ESTree.Node & { parent?: ESTree.Node }).parent;
        if (parent?.type !== "CallExpression" || parent.callee !== node)
          context.report({ node, message: CALL_MESSAGE });
      },
      ExportNamedDeclaration(node) {
        if (namesExpoImage(node.source as ESTree.Node | null) && node.exportKind !== "type")
          context.report({ node, message: LOAD_MESSAGE });
      },
      ExportAllDeclaration(node) {
        if (namesExpoImage(node.source as ESTree.Node) && node.exportKind !== "type")
          context.report({ node, message: LOAD_MESSAGE });
      },
      ImportExpression(node) {
        if (namesExpoImage(node.source as ESTree.Node))
          context.report({ node, message: LOAD_MESSAGE });
      },
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || !images.has(node.name.name)) return;
        const spread = node.attributes.find((attribute) => attribute.type === "JSXSpreadAttribute");
        if (spread) {
          context.report({ node: spread, message: SPREAD_MESSAGE });
          return;
        }
        let memory = false;
        for (const attribute of node.attributes) {
          if (attribute.type === "JSXSpreadAttribute") continue;
          if (attribute.name.type === "JSXIdentifier" && attribute.name.name === "cachePolicy") {
            memory = isMemoryLiteral(attribute.value as ESTree.Node | null);
          }
          if (attribute.name.type === "JSXIdentifier" && attribute.name.name === "placeholder") {
            context.report({ node: attribute, message: PLACEHOLDER_MESSAGE });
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
          callee.property.type !== "Identifier" ||
          // A parameter or local of the same name is something else.
          !importsExpoImage(callee.object)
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
