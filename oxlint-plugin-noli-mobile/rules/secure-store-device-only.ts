import { defineRule, type ESTree, type Scope, type Variable } from "@oxlint/plugins";

const MODULE = "expo-secure-store";

// The argument that carries the options, by function.
const OPTIONS_ARGUMENT = new Map([
  ["getItem", 1],
  ["getItemAsync", 1],
  ["deleteItemAsync", 1],
  ["setItem", 2],
  ["setItemAsync", 2],
]);

// Classes that cannot migrate to another device through a backup or restore (section 9.3 of
// .noli-port/PORT-PLAN.md).
const DEVICE_ONLY_CLASSES = new Set([
  "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY",
  "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
]);

const MESSAGE =
  "Pass expo-secure-store a keychainAccessible class that stays on this device: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, or WHEN_UNLOCKED_THIS_DEVICE_ONLY where the item is read only in the foreground (section 9.3 of .noli-port/PORT-PLAN.md). Its default can migrate the item to another device through a backup. Write the options as a const object literal without spreads, so the class can be checked.";

const ESCAPE_MESSAGE =
  "Call expo-secure-store's storage functions directly, as SecureStore.setItemAsync(…) or an imported setItemAsync(…), so their keychain class can be checked.";

const LOAD_MESSAGE =
  "Import expo-secure-store statically and call it here; a re-export, require() or import() hides its calls from the keychain-class check.";

// The module or a path inside it, as a string or a template without expressions.
function namesModule(node: ESTree.Node | null | undefined, exact = false): boolean {
  const value =
    node?.type === "Literal"
      ? node.value
      : node?.type === "TemplateLiteral" && node.expressions.length === 0
        ? node.quasis[0]?.value.cooked
        : null;
  return (
    typeof value === "string" && (value === MODULE || (!exact && value.startsWith(`${MODULE}/`)))
  );
}

// expo-modules-core's loaders reach the native module itself.
const NATIVE_LOADERS = new Set(["requireNativeModule", "requireOptionalNativeModule"]);

type Named = ESTree.Node & { readonly name: string };

// A name in a type: `SecureStore.SecureStoreOptions` as a type, or `typeof SecureStore`.
function typeOnly(identifier: ESTree.Node): boolean {
  let parent = identifier.parent;
  while (parent?.type === "TSQualifiedName") parent = parent.parent;
  return parent?.type === "TSTypeReference" || parent?.type === "TSTypeQuery";
}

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
    const { sourceCode } = context;
    const imports: Variable[] = [];
    const calls: Array<{ node: ESTree.CallExpression; method: string }> = [];

    // The variable a name refers to, as scope analysis resolved it (values and types apart); null
    // for a global.
    const variableOf = (identifier: Named): Variable | null => {
      for (let scope: Scope | null = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const reference = scope.references.find((entry) => entry.identifier === identifier);
        if (reference) return reference.resolved;
      }
      return null;
    };

    // What a name imports from expo-secure-store: "*" for the namespace, or the export's name.
    const importedAs = (variable: Variable | null): string | null => {
      const definition = variable?.defs[0];
      if (definition?.type !== "ImportBinding") return null;
      const declaration = definition.parent;
      if (declaration?.type !== "ImportDeclaration" || declaration.source.value !== MODULE) {
        return null;
      }
      const specifier = definition.node;
      if (specifier.type === "ImportNamespaceSpecifier") return "*";
      if (specifier.type === "ImportSpecifier") return propertyName(specifier.imported);
      return null;
    };

    // The expo-secure-store export a callee or a class value names, if it names one.
    const exportName = (node: ESTree.Node): string | null => {
      if (
        node.type === "MemberExpression" &&
        !node.computed &&
        node.object.type === "Identifier" &&
        importedAs(variableOf(node.object)) === "*"
      ) {
        return propertyName(node.property);
      }
      if (node.type === "Identifier") {
        const name = importedAs(variableOf(node));
        return name === "*" ? null : name;
      }
      return null;
    };

    // Only a literal whose last keychainAccessible names a device-only class, with nothing that
    // could override it: no spreads and no computed keys.
    const objectKeepsToDevice = (object: ESTree.ObjectExpression): boolean => {
      if (object.properties.some((property) => property.type !== "Property" || property.computed)) {
        return false;
      }
      const accessible = object.properties
        .filter(
          (property): property is ESTree.ObjectProperty =>
            property.type === "Property" && propertyName(property.key) === "keychainAccessible",
        )
        .at(-1);
      const name = accessible ? exportName(accessible.value) : null;
      return name !== null && DEVICE_ONLY_CLASSES.has(name);
    };

    // An identifier passed as the options of a storage call.
    const isOptionsArgument = (identifier: ESTree.Node): boolean => {
      const call = identifier.parent;
      if (call?.type !== "CallExpression") return false;
      const method = exportName(call.callee as ESTree.Node);
      const index = method === null ? undefined : OPTIONS_ARGUMENT.get(method);
      return index !== undefined && call.arguments[index] === identifier;
    };

    const keepsToDevice = (argument: ESTree.Node | undefined): boolean => {
      if (!argument) return false;
      const options = unwrapped(argument);
      if (options.type === "ObjectExpression") return objectKeepsToDevice(options);
      if (options.type !== "Identifier") return false;
      // The one binding the name resolves to: a const name bound to an object literal, used only as
      // the options of storage calls, so nothing can change it after its declaration.
      const variable = variableOf(options);
      const definitions = variable?.defs ?? [];
      const definition = definitions[0];
      if (!variable || definitions.length !== 1 || definition?.type !== "Variable") return false;
      const declarator = definition.node;
      const declaration = definition.parent;
      if (
        declarator.type !== "VariableDeclarator" ||
        declarator.id.type !== "Identifier" ||
        declaration?.type !== "VariableDeclaration" ||
        declaration.kind !== "const" ||
        !declarator.init ||
        !variable.references.every(
          (reference) =>
            reference.init ||
            typeOnly(reference.identifier as ESTree.Node) ||
            isOptionsArgument(reference.identifier as ESTree.Node),
        )
      ) {
        return false;
      }
      const init = unwrapped(declarator.init);
      return init.type === "ObjectExpression" && objectKeepsToDevice(init);
    };

    // A reference to a storage function, or to the namespace, other than a direct call. A cast or
    // `satisfies` around one is a value too, so only type positions are exempt.
    const escapes = (identifier: ESTree.Node, namespace: boolean): boolean => {
      const parent = identifier.parent;
      if (!parent || typeOnly(identifier)) return false;
      if (!namespace) return !(parent.type === "CallExpression" && parent.callee === identifier);
      if (parent.type !== "MemberExpression" || parent.object !== identifier || parent.computed) {
        return true;
      }
      const name = propertyName(parent.property);
      if (name === null || !OPTIONS_ARGUMENT.has(name)) return false;
      return !(parent.parent?.type === "CallExpression" && parent.parent.callee === parent);
    };

    return {
      ImportDeclaration(node) {
        if (namesModule(node.source, true)) imports.push(...sourceCode.getDeclaredVariables(node));
        else if (namesModule(node.source) && node.importKind !== "type") {
          context.report({ node, message: LOAD_MESSAGE });
        }
      },
      TSImportEqualsDeclaration(node) {
        if (
          node.moduleReference.type === "TSExternalModuleReference" &&
          namesModule(node.moduleReference.expression)
        ) {
          context.report({ node, message: LOAD_MESSAGE });
        }
      },
      ExportNamedDeclaration(node) {
        const typesOnly =
          node.exportKind === "type" ||
          (node.specifiers.length > 0 &&
            node.specifiers.every((specifier) => specifier.exportKind === "type"));
        if (namesModule(node.source) && !typesOnly) {
          context.report({ node, message: LOAD_MESSAGE });
        }
      },
      ExportAllDeclaration(node) {
        if (namesModule(node.source) && node.exportKind !== "type") {
          context.report({ node, message: LOAD_MESSAGE });
        }
      },
      ImportExpression(node) {
        if (namesModule(node.source as ESTree.Node))
          context.report({ node, message: LOAD_MESSAGE });
      },
      CallExpression(node) {
        if (node.callee.type === "Identifier") {
          // A configured global has no definitions; only a local binding shadows it.
          const variable = variableOf(node.callee);
          const global = variable === null || variable.defs.length === 0;
          const [first] = node.arguments;
          if (
            (global && node.callee.name === "require" && namesModule(first as ESTree.Node)) ||
            (NATIVE_LOADERS.has(node.callee.name) &&
              first?.type === "Literal" &&
              first.value === "ExpoSecureStore")
          ) {
            context.report({ node, message: LOAD_MESSAGE });
          }
        }
        const method = exportName(node.callee as ESTree.Node);
        if (method !== null && OPTIONS_ARGUMENT.has(method)) calls.push({ node, method });
      },
      "Program:exit"() {
        for (const { node, method } of calls) {
          const index = OPTIONS_ARGUMENT.get(method) ?? -1;
          // A spread at or before the options' place moves which argument they really are.
          const spread = node.arguments
            .slice(0, index + 1)
            .some((argument) => argument.type === "SpreadElement");
          if (spread || !keepsToDevice(node.arguments[index] as ESTree.Node)) {
            context.report({ node, message: MESSAGE });
          }
        }
        for (const variable of imports) {
          const imported = importedAs(variable);
          const namespace = imported === "*";
          if (!namespace && (imported === null || !OPTIONS_ARGUMENT.has(imported))) continue;
          for (const reference of variable.references) {
            const identifier = reference.identifier as ESTree.Node;
            if (escapes(identifier, namespace)) {
              context.report({ node: identifier, message: ESCAPE_MESSAGE });
            }
          }
        }
      },
    };
  },
});
