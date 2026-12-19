import { defineRule, type ESTree } from "@oxlint/plugins";

const MODULE = "expo-secure-store";

// The argument that carries the options, by function.
const OPTIONS_ARGUMENT = new Map([
  ["getItem", 1],
  ["getItemAsync", 1],
  ["deleteItemAsync", 1],
  ["setItem", 2],
  ["setItemAsync", 2],
]);

// Never in a backup or on another device (section 9.3 of .noli-port/PORT-PLAN.md). The deprecated
// ALWAYS_THIS_DEVICE_ONLY gives no protection, so it does not count.
const DEVICE_ONLY_CLASSES = new Set([
  "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY",
  "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  "WHEN_PASSCODE_SET_THIS_DEVICE_ONLY",
]);

const MESSAGE =
  "Pass expo-secure-store a keychainAccessible class that stays on this device: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, or WHEN_UNLOCKED_THIS_DEVICE_ONLY where the item is read only in the foreground (section 9.3 of .noli-port/PORT-PLAN.md). Its default can move the item to another device through a backup.";

// `{ … } as const` and `{ … } satisfies T` are still the object.
function unwrapped(node: ESTree.Node): ESTree.Node {
  return node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression"
    ? unwrapped(node.expression)
    : node;
}

function propertyName(node: ESTree.Node) {
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a this-device-only keychain class on every expo-secure-store read, write and delete.",
    },
  },
  create(context) {
    const namespaces = new Set<string>();
    // Local name of each function or class constant imported by name.
    const imported = new Map<string, string>();
    const objects = new Map<string, ESTree.ObjectExpression>();
    const calls: Array<{ node: ESTree.CallExpression; method: string }> = [];

    const exportName = (node: ESTree.Node): string | null => {
      if (
        node.type === "MemberExpression" &&
        !node.computed &&
        node.object.type === "Identifier" &&
        namespaces.has(node.object.name)
      ) {
        return propertyName(node.property);
      }
      if (node.type === "Identifier") return imported.get(node.name) ?? null;
      return null;
    };

    const keepsToDevice = (argument: ESTree.Node | undefined): boolean => {
      const options = argument && unwrapped(argument);
      const object =
        options?.type === "Identifier"
          ? objects.get(options.name)
          : options?.type === "ObjectExpression"
            ? options
            : undefined;
      if (!object) return false;
      const property = object.properties.find(
        (entry): entry is ESTree.ObjectProperty =>
          entry.type === "Property" && propertyName(entry.key) === "keychainAccessible",
      );
      const accessible = property ? exportName(property.value) : null;
      return accessible !== null && DEVICE_ONLY_CLASSES.has(accessible);
    };

    return {
      ImportDeclaration(node) {
        if (node.source.value !== MODULE) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name);
          else if (specifier.type === "ImportSpecifier") {
            imported.set(specifier.local.name, propertyName(specifier.imported) ?? "");
          }
        }
      },
      VariableDeclarator(node) {
        const init = node.init && unwrapped(node.init);
        if (node.id.type === "Identifier" && init?.type === "ObjectExpression") {
          objects.set(node.id.name, init);
        }
      },
      CallExpression(node) {
        const method = exportName(node.callee as ESTree.Node);
        if (method !== null && OPTIONS_ARGUMENT.has(method)) calls.push({ node, method });
      },
      "Program:exit"() {
        for (const { node, method } of calls) {
          if (!keepsToDevice(node.arguments[OPTIONS_ARGUMENT.get(method) ?? -1] as ESTree.Node)) {
            context.report({ node, message: MESSAGE });
          }
        }
      },
    };
  },
});
