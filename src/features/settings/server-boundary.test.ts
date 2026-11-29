/** @jest-environment node */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

import { EXCLUDED_OPERATIONS, excludedReason, type CommandShape } from "./server-boundary";

const ROOT = path.join(__dirname, "..", "..", "..");

/**
 * App source a route can reach: src and the native modules' TypeScript,
 * without tests, fixtures and downloaded native artifacts (`vendor`).
 */
function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) {
      return ["node_modules", "__fixtures__", "testing", "ios", "android", "vendor"].includes(name)
        ? []
        : sourceFiles(full);
    }
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts")
      ? [full]
      : [];
  });
}

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;
}

function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const member of object.properties) {
    if (
      ts.isPropertyAssignment(member) &&
      (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
      member.name.text === name
    ) {
      return member.initializer;
    }
    if (ts.isShorthandPropertyAssignment(member) && member.name.text === name) return member.name;
  }
  return undefined;
}

/** The app compiled once, with the contracts' command types to compare against. */
interface Checked {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly uiCommand: ts.Type;
  readonly clientCall: ts.Type;
  readonly commandResult: ts.Type;
  /**
   * Every command name, and every `op`/`action` value of the commands with
   * excluded operations: the strings whose origin decides what is sent.
   */
  readonly discriminants: ReadonlySet<string>;
}

const TYPES_FILE = path.join(ROOT, "src", "__boundary_types__.ts");

/** Compiles the app with the repository's tsconfig, plus `extra` files that exist only in memory. */
function compile(extra: ReadonlyMap<string, string> = new Map()): Checked {
  const config = ts.getParsedCommandLineOfConfigFile(path.join(ROOT, "tsconfig.json"), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  })!;
  const virtual = new Map(extra);
  virtual.set(
    TYPES_FILE,
    `import type { ClientCall, UiCommand, UiCommandResult } from "@melonsmasher/noli-contracts";
     export declare const uiCommand: UiCommand;
     export declare const clientCall: ClientCall;
     export declare const commandResult: UiCommandResult;`,
  );
  const host = ts.createCompilerHost(config.options, true);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, language, ...rest) => {
    const text = virtual.get(path.resolve(name));
    return text === undefined
      ? getSourceFile(name, language, ...rest)
      : ts.createSourceFile(name, text, language, true);
  };
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => virtual.has(path.resolve(name)) || fileExists(name);
  const program = ts.createProgram(
    [...config.fileNames, ...virtual.keys()],
    { ...config.options, noEmit: true },
    host,
  );
  const checker = program.getTypeChecker();
  const declared = (name: string): ts.Type => {
    let type: ts.Type | null = null;
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText() === name) {
        type = checker.getTypeAtLocation(node.name);
      }
      ts.forEachChild(node, visit);
    };
    visit(program.getSourceFile(TYPES_FILE)!);
    if (!type) throw new Error(`The contracts' ${name} type wasn't found.`);
    return type;
  };
  const uiCommand = declared("uiCommand");
  const at = program.getSourceFile(TYPES_FILE)!;
  const discriminants = new Set<string>();
  for (const member of uiCommand.isUnion() ? uiCommand.types : [uiCommand]) {
    const names = propertyLiterals(checker, member, "command", at) ?? [];
    names.forEach((name) => discriminants.add(name));
    for (const name of names) {
      const key = EXCLUDED_OPERATIONS[name]?.key;
      const request = key ? checker.getPropertyOfType(member, "request") : undefined;
      if (!key || !request) continue;
      const requestType = checker.getTypeOfSymbolAtLocation(request, at);
      for (const variant of requestType.isUnion() ? requestType.types : [requestType]) {
        const values = propertyLiterals(checker, variant, key, at) ?? [];
        values.forEach((value) => discriminants.add(value));
      }
    }
  }
  return {
    program,
    checker,
    uiCommand,
    clientCall: declared("clientCall"),
    commandResult: declared("commandResult"),
    discriminants,
  };
}

const LOOSE = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;

/**
 * Whether a value of `type` is a command, or a call wrapping one: the
 * contracts' `ClientCall`, or any object whose `command` is a command (the
 * runtime's own `ClientCall` takes a wider `expected`).
 */
function commandish(checked: Checked, type: ts.Type): boolean {
  if (type.flags & LOOSE) return false;
  const { checker } = checked;
  if (
    checker.isTypeAssignableTo(type, checked.uiCommand) ||
    checker.isTypeAssignableTo(type, checked.clientCall)
  ) {
    return true;
  }
  const command = checker.getPropertyOfType(type, "command");
  if (!command?.valueDeclaration) return false;
  const inner = checker.getTypeOfSymbol(command);
  return !(inner.flags & LOOSE) && checker.isTypeAssignableTo(inner, checked.uiCommand);
}

/**
 * Whether a value of `type` carries a command name or operation: a string
 * literal among the discriminants, or an object whose `command`, `op`,
 * `action` or `request` does. Such a value is only as trustworthy as its
 * origin, so an untyped or asserted one can't be read.
 */
function discriminated(checked: Checked, type: ts.Type, depth = 3): boolean {
  if (type.flags & LOOSE || depth === 0) return false;
  if (type.isUnion()) {
    const members = type.types.filter(
      (member) => !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
    );
    // A union of strings carries a discriminant only if every member is one:
    // only such a value can be used as a command name or an operation.
    if (members.every((member) => member.isStringLiteral())) {
      return (
        members.length > 0 &&
        members.every(
          (member) => member.isStringLiteral() && checked.discriminants.has(member.value),
        )
      );
    }
    return members.some((member) => discriminated(checked, member, depth));
  }
  if (type.isStringLiteral()) return checked.discriminants.has(type.value);
  if (!(type.flags & ts.TypeFlags.Object) && !type.isIntersection()) return false;
  return ["command", "op", "action", "request"].some((name) => {
    const symbol = checked.checker.getPropertyOfType(type, name);
    return (
      symbol !== undefined &&
      symbol.valueDeclaration !== undefined &&
      discriminated(checked, checked.checker.getTypeOfSymbol(symbol), depth - 1)
    );
  });
}

/**
 * What the scan must trace to its origin: a command, a `ClientCall`, or a
 * value carrying a discriminant. A command's result (or none) carries one too,
 * but it is what the server answered, not something sent.
 */
function traced(checked: Checked, type: ts.Type): boolean {
  const answered = checked.checker.getNonNullableType(type);
  if (
    !(answered.flags & LOOSE) &&
    checked.checker.isTypeAssignableTo(answered, checked.commandResult)
  ) {
    return false;
  }
  return commandish(checked, type) || discriminated(checked, type);
}

/**
 * The strings a value of `type` can be: a string literal or a union of them,
 * through a type parameter's constraint (members a constraint rules out are
 * `never`). Null for anything wider, such as `string`.
 */
function literals(checker: ts.TypeChecker, type: ts.Type): readonly string[] | null {
  const constrained = checker.getBaseConstraintOfType(type) ?? type;
  const members = constrained.isUnion() ? constrained.types : [constrained];
  const values: string[] = [];
  for (const member of members) {
    if (member.flags & ts.TypeFlags.Never) continue;
    if (!member.isStringLiteral()) return null;
    values.push(member.value);
  }
  return values;
}

/** The literals of the `name` property of every member of `type`, or null when one isn't literal. */
function propertyLiterals(
  checker: ts.TypeChecker,
  type: ts.Type,
  name: string,
  at: ts.Node,
): readonly string[] | null {
  const constrained = checker.getBaseConstraintOfType(type) ?? type;
  const members = constrained.isUnion() ? constrained.types : [constrained];
  const values: string[] = [];
  for (const member of members) {
    if (member.flags & ts.TypeFlags.Never) continue;
    const symbol = checker.getPropertyOfType(member, name);
    const found = symbol && literals(checker, checker.getTypeOfSymbolAtLocation(symbol, at));
    if (!found) return null;
    values.push(...found);
  }
  return values;
}

interface Reviewed {
  readonly file: string;
  /** The source text the scan can't vouch for. */
  readonly value: string;
  readonly why: string;
}

/**
 * Values the scan can't vouch for, each reviewed by hand with the reason it
 * sends no excluded command. An entry whose file is in this build must still
 * be found, so a stale entry fails the scan; a new one needs its own reason.
 */
const REVIEWED: readonly Reviewed[] = [
  {
    file: "src/data/app-data.ts",
    value: "JSON.parse(held.call) as ClientCall",
    why:
      "retries a held send: the ClientCall send() itself wrote, around its turns.send/queued.add literal, " +
      "and stored with the send in this phone's encrypted cache",
  },
  {
    file: "src/data/app-data.ts",
    value: "{ ...parsed.command, images } as UiCommand",
    why:
      "retries a held send: the turns.send/queued.add command send() wrote as a literal and journaled, " +
      "with its images reattached",
  },
  {
    file: "src/features/composer/submit.ts",
    value: "noliCommand(body)",
    why:
      "the pinned @melonsmasher/noli-presentation composer table returns a Noli slash command typed " +
      "threads.settle | threads.unsettle | threads.archive; no excluded command is in it",
  },
  {
    file: "src/features/tasks/model/commands.ts",
    value: "op as keyof typeof APPROVAL_OPS",
    why: "commandEffect() looks up the op of a command it was handed in APPROVAL_OPS; it builds and sends nothing",
  },
  {
    file: "src/features/tasks/model/commands.ts",
    value: "name as TasksCommandName",
    why: "commandEffect() looks up the name of a command it was handed in TASKS_COMMANDS; it builds and sends nothing",
  },
];

interface Found {
  readonly file: string;
  readonly line: number;
  /** The command as it may be sent, or why the scan can't vouch for it. */
  readonly shape: CommandShape | { readonly unreadable: string };
}

/**
 * The commands a file sends, checked where each command value starts rather
 * than where it is sent, so the layers that only pass a command on need no
 * exemption:
 *
 * - An object literal the type checker accepts as a `UiCommand` is a command.
 *   Its name and its `op`/`action` are read from the literal's types:
 *   string literals, `const` names, conditionals and narrowed generics all
 *   resolve to the literal union they may be. A literal that isn't a
 *   `UiCommand` (an operation record, a tool card's arguments) sends nothing.
 * - Anything else that becomes a command or `ClientCall` without such a
 *   literal can't be read, and fails unless reviewed: a type assertion to
 *   one, an `any` or `never` value where one is expected, a type predicate
 *   that declares one, and a call whose command-typed result its declaration
 *   doesn't promise (an ambient function, a generic instantiated as one).
 */
function commandsIn(
  checked: Checked,
  file: string,
  reviewed: readonly Reviewed[] = [],
  used = new Set<Reviewed>(),
): Found[] {
  const { checker, program } = checked;
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`${file} isn't in the program.`);
  const relative = path.relative(ROOT, file);
  const found: Found[] = [];
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const unreadable = (node: ts.Node, why: string) => {
    const text = node.getText(source);
    const exempt = reviewed.find((entry) => entry.file === relative && entry.value === text);
    if (exempt) {
      used.add(exempt);
      return;
    }
    found.push({ file: relative, line: lineOf(node), shape: { unreadable: `${text} ${why}` } });
  };
  /**
   * Whether `node` is an object literal the checker accepts as a command
   * (scanned as one), however its `command` is spelled: a plain or computed
   * key, or a spread. Its name is read from its type.
   */
  const commandLiteral = (node: ts.Expression) => {
    const value = unwrap(node);
    if (!ts.isObjectLiteralExpression(value)) return false;
    const type = checker.getTypeAtLocation(value);
    return !(type.flags & LOOSE) && checker.isTypeAssignableTo(type, checked.uiCommand);
  };
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node) && commandLiteral(node)) {
      const type = checker.getTypeAtLocation(node);
      const names = propertyLiterals(checker, type, "command", node);
      if (!names) {
        unreadable(property(node, "command") ?? node, "can't be read as a command name");
      } else {
        for (const name of names) {
          const key = EXCLUDED_OPERATIONS[name]?.key;
          const request = key ? checker.getPropertyOfType(type, "request") : undefined;
          const operations =
            key && request
              ? propertyLiterals(
                  checker,
                  checker.getTypeOfSymbolAtLocation(request, node),
                  key,
                  node,
                )
              : null;
          const shapes: CommandShape[] =
            key && operations
              ? operations.map((value) => ({ command: name, request: { [key]: value } }))
              : [{ command: name, request: null }];
          for (const shape of shapes) found.push({ file: relative, line: lineOf(node), shape });
        }
      }
    }
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const constAssertion =
        ts.isTypeReferenceNode(node.type) && node.type.typeName.getText(source) === "const";
      const target = checker.getTypeAtLocation(node);
      if (!constAssertion && commandish(checked, target) && !commandLiteral(node.expression)) {
        unreadable(node, "asserts a command the scan can't read");
      } else if (!constAssertion && traced(checked, target)) {
        // `any` is assignable to everything, so an untyped source (or one
        // laundered through `unknown`) is refused before assignability is asked.
        const from = checker.getTypeAtLocation(node.expression);
        if (from.flags & LOOSE || !checker.isTypeAssignableTo(from, target)) {
          unreadable(node, "asserts a command name or operation the scan can't read");
        }
      }
    }
    if (ts.isTypePredicateNode(node) && node.type) {
      if (commandish(checked, checker.getTypeFromTypeNode(node.type))) {
        unreadable(node, "declares a command the scan can't read");
      }
    }
    // A command literal's own name is read (or refused) above.
    const ownName =
      node.parent !== undefined &&
      ts.isPropertyAssignment(node.parent) &&
      node.parent.name.getText(source) === "command" &&
      commandLiteral(node.parent.parent);
    if (ts.isExpression(node) && !ownName) {
      const contextual = untypedSlot(node) ? checker.getContextualType(node) : undefined;
      if (contextual && traced(checked, contextual)) {
        const type = checker.getTypeAtLocation(node);
        if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) {
          unreadable(
            node,
            commandish(checked, contextual)
              ? "passes an untyped value where a command is expected"
              : "passes an untyped value where a command name or operation is expected",
          );
        }
      }
    }
    const called = ts.isCallExpression(node) ? checker.getTypeAtLocation(node) : null;
    if (ts.isCallExpression(node) && called && traced(checked, called)) {
      const declaration = checker.getResolvedSignature(node)?.getDeclaration();
      // Implemented in the app (a function, or a function-typed slot an app
      // function fills) and typed to return a command: what it returns is
      // scanned where it is written. Ambient and generic ones aren't.
      const promised =
        declaration &&
        !declaration.getSourceFile().isDeclarationFile &&
        (ts.getCombinedModifierFlags(declaration as ts.Declaration) & ts.ModifierFlags.Ambient) ===
          0 &&
        traced(
          checked,
          checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(declaration)!),
        );
      if (!promised) unreadable(node, "returns a command the scan can't trace");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Whether `node` fills a slot that has a contextual type: an argument, an
 * initialiser (of a variable, parameter or property), an assigned value, an
 * array element, a property or a return.
 */
function untypedSlot(node: ts.Expression): boolean {
  const parent = node.parent;
  return (
    (ts.isBinaryExpression(parent) &&
      parent.right === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
    ((ts.isParameter(parent) || ts.isPropertyDeclaration(parent)) && parent.initializer === node) ||
    ts.isArrayLiteralExpression(parent) ||
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.some((argument) => argument === node) === true) ||
    (ts.isVariableDeclaration(parent) && parent.initializer === node) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    (ts.isReturnStatement(parent) && parent.expression === node) ||
    (ts.isArrowFunction(parent) && parent.body === node)
  );
}

function refusals(found: readonly Found[], where: (found: Found) => string): string[] {
  return found.flatMap((entry) => {
    const reason =
      "unreadable" in entry.shape ? entry.shape.unreadable : excludedReason(entry.shape);
    return reason ? [`${where(entry)}: ${reason}`] : [];
  });
}

const PLANTED_FILE = path.join(ROOT, "src", "__planted__.ts");
const PLANTED = `import type { ClientCall, GatewayRequest, RatesInput, UiCommand } from "@melonsmasher/noli-contracts";
declare const data: { call(machine: string, call: ClientCall): void };
declare const m: string;
declare const wide: boolean;
declare const rates: RatesInput;
declare function load<T>(): T;
declare function choose(): UiCommand;
const name = "omp.update";
const COMMANDS = { update: "server.info" };
COMMANDS.update = "omp.update";
export function plant(kind: "server.info" | "omp.install", request: Extract<GatewayRequest, { op: "accounts.list" | "pricing.set" }>, raw: unknown, text: string): void {
  data.call(m, { command: { command: name } });
  data.call(m, { command: { command: wide ? "server.info" : "bridge.update" } });
  data.call(m, { command: { command: kind } });
  data.call(m, { command: { command: "gateway", request } });
  data.call(m, { command: { command: COMMANDS.update } as UiCommand });
  data.call(m, { command: choose(), expected: 1 });
  data.call(m, { command: raw as UiCommand });
  data.call(m, { command: JSON.parse(text) });
  data.call(m, { command: load<UiCommand>() });
  data.call(m, { command: { command: "server.info" } });
  data.call(m, { command: wide ? { command: "server.info" } : { command: "diagnostics.capture", duration_minutes: 5 } });
}
export function isCommand(value: unknown): value is UiCommand { return typeof value === "object"; }
export const known = { command: "settings.get" } as const;
const KEY = "command";
export function bypass(text: string, wider: string): void {
  data.call(m, { command: { ["command"]: "omp.update" } });
  data.call(m, { command: { [KEY]: "settings.patch", patch: {} } });
  data.call(m, { command: { command: "gateway", request: { ["op"]: "pricing.set", model: "m", effective_from_ms: 0, rates } } });
  const commandName: "server.info" = JSON.parse(text);
  data.call(m, { command: { command: commandName } });
  const op: "accounts.list" = JSON.parse(text);
  data.call(m, { command: { command: "gateway", request: { op } } });
  const action: "list" = JSON.parse(text);
  data.call(m, { command: { command: "tasks.schedules", request: { action } } });
  data.call(m, { command: { command: wider as "server.info" } });
  let cmd: UiCommand;
  cmd = JSON.parse(text);
  data.call(m, { command: cmd });
  let later: "accounts.list";
  later = JSON.parse(text);
  data.call(m, { command: { command: "gateway", request: { op: later } } });
  const asserted = JSON.parse(text) as "server.info";
  data.call(m, { command: { command: asserted } });
  const assertedOp = <"accounts.list">JSON.parse(text);
  data.call(m, { command: { command: "gateway", request: { op: assertedOp } } });
  const laundered = JSON.parse(text) as unknown as "list";
  data.call(m, { command: { command: "tasks.schedules", request: { action: laundered } } });
}
`;

let checked: Checked;
beforeAll(() => {
  checked = compile(new Map([[PLANTED_FILE, PLANTED]]));
}, 180_000);

describe("the mobile server-configuration boundary", () => {
  it("refuses configuration and administration, and lets the work surface through", () => {
    expect(excludedReason({ command: "settings.patch" })).toMatch(/server settings/);
    expect(excludedReason({ command: "preferences.apply" })).toMatch(/server preferences/);
    expect(excludedReason({ command: "access.revoke" })).toMatch(/revoking controllers/);
    for (const command of ["diagnostics.get", "diagnostics.export", "diagnostics.capture"]) {
      expect(excludedReason({ command })).toBe(`${command} is server diagnostics`);
    }
    expect(excludedReason({ command: "gateway", request: { op: "pricing.set" } })).toMatch(
      /gateway administration/,
    );
    expect(excludedReason({ command: "gateway", request: { op: "accounts.check_now" } })).toMatch(
      /gateway administration/,
    );
    expect(excludedReason({ command: "forge", request: { op: "logout" } })).toMatch(
      /forge account/,
    );
    expect(excludedReason({ command: "tasks.schedules", request: { action: "save" } })).toMatch(
      /schedule/,
    );
    // Unknown operations are refused: the boundary can't vouch for them.
    expect(excludedReason({ command: "gateway", request: null })).toMatch(/without a known op/);

    expect(excludedReason({ command: "preferences.get" })).toBeNull();
    expect(excludedReason({ command: "settings.get" })).toBeNull();
    expect(excludedReason({ command: "turns.send" })).toBeNull();
    expect(excludedReason({ command: "gateway", request: { op: "usage.overview" } })).toBeNull();
    expect(excludedReason({ command: "forge", request: { op: "cache_context" } })).toBeNull();
    expect(excludedReason({ command: "tasks.schedules", request: { action: "list" } })).toBeNull();
  });

  it("allows the native settings read without allowing native configuration or execution", () => {
    expect(excludedReason({ command: "omp.control", request: { action: "settings" } })).toBeNull();
    for (const action of ["apply", "runtime_paths", "resource_run", "sync_resolve"]) {
      expect(excludedReason({ command: "omp.control", request: { action } })).not.toBeNull();
    }
    expect(excludedReason({ command: "omp.control", request: null })).not.toBeNull();
  });

  it("plants only type-correct code, as the app would have to be", () => {
    const planted = checked.program.getSourceFile(PLANTED_FILE)!;
    expect(
      checked.program
        .getSemanticDiagnostics(planted)
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
    ).toEqual([]);
  });

  it("finds an excluded command however it is spelled, and fails closed on what it can't read (negative control)", () => {
    const refused = refusals(commandsIn(checked, PLANTED_FILE), (found) => `${found.line}`);
    expect(refused).toEqual([
      "12: omp.update is OMP update",
      "13: bridge.update is Noli plugin update",
      "14: omp.install is OMP installation",
      "15: gateway pricing.set is gateway administration",
      "16: { command: COMMANDS.update } as UiCommand asserts a command the scan can't read",
      "17: choose() returns a command the scan can't trace",
      "18: raw as UiCommand asserts a command the scan can't read",
      "19: JSON.parse(text) can't be read as a command name",
      "20: load<UiCommand>() returns a command the scan can't trace",
      "22: diagnostics.capture is server diagnostics",
      "24: value is UiCommand declares a command the scan can't read",
      // Computed keys are read.
      "28: omp.update is OMP update",
      "29: settings.patch is server settings",
      "30: gateway pricing.set is gateway administration",
      // An annotated name or operation is only as good as its origin.
      "31: JSON.parse(text) passes an untyped value where a command name or operation is expected",
      "33: JSON.parse(text) passes an untyped value where a command name or operation is expected",
      "35: JSON.parse(text) passes an untyped value where a command name or operation is expected",
      '37: wider as "server.info" asserts a command name or operation the scan can\'t read',
      // Assignments are origins too.
      "39: JSON.parse(text) passes an untyped value where a command is expected",
      "42: JSON.parse(text) passes an untyped value where a command name or operation is expected",
      // An assertion from an untyped value is no origin either.
      '44: JSON.parse(text) as "server.info" asserts a command name or operation the scan can\'t read',
      '46: <"accounts.list">JSON.parse(text) asserts a command name or operation the scan can\'t read',
      '48: JSON.parse(text) as unknown as "list" asserts a command name or operation the scan can\'t read',
    ]);
    // The allowed ones are read too, not skipped.
    expect(
      commandsIn(checked, PLANTED_FILE).flatMap((found) =>
        "command" in found.shape ? [found.shape.command] : [],
      ),
    ).toEqual(expect.arrayContaining(["server.info", "settings.get", "gateway"]));
  });

  it("sends no excluded command from any mobile route", () => {
    const files = [
      ...sourceFiles(path.join(ROOT, "src")),
      ...sourceFiles(path.join(ROOT, "modules")),
    ];
    const used = new Set<Reviewed>();
    const commands = files.flatMap((file) => commandsIn(checked, file, REVIEWED, used));
    // Positive control: the scan reads the app, so commands this build sends are found.
    expect(
      commands.flatMap((found) => ("command" in found.shape ? [found.shape.command] : [])),
    ).toEqual(expect.arrayContaining(["turns.send", "queued.add", "threads.history"]));
    expect(refusals(commands, (found) => `${found.file}:${found.line}`)).toEqual([]);
    // Every reviewed exemption whose file is in this build still matches the code it was reviewed for.
    expect(
      REVIEWED.filter((entry) => existsSync(path.join(ROOT, entry.file)) && !used.has(entry)),
    ).toEqual([]);
  });
});
