import { composerReferences } from "@melonsmasher/noli-presentation/composer";
import type { Token, Tokens } from "marked";
import { createContext, memo, use, useMemo, type ReactNode } from "react";
import { Alert, Linking, ScrollView, StyleSheet, Text, View, type TextStyle } from "react-native";

import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import {
  useMarkdownColors,
  useTheme,
  type MarkdownColors,
  type MobileColors,
} from "../../../ui/theme";
import { FONT_WEIGHT, MONO, TYPE_SCALE, type TypeRoleName } from "../../../ui/typography";
import { CodeBlock, LARGE_TEXT_CHARS, textChunks } from "../code/CodeBlock";
import { copyText } from "../parts";
import { inlineText, lexMarkdown } from "./lexer";
import { linkTarget, type LinkTarget, type MarkdownPolicy } from "./links";

/**
 * What a tapped link does. Links open only from an explicit tap, never on
 * their own; web and mail links go to the OS, everything Noli-specific to the
 * conversation that rendered them.
 */
export interface LinkActions {
  /** A forge handle (`noli-forge:`); without a handler its validated web URL opens. */
  readonly forge?: (target: Extract<LinkTarget, { kind: "forge" }>) => void;
  /** A captured context reference (`noli-context:`): reveal its source. */
  readonly context?: (target: Extract<LinkTarget, { kind: "context" }>) => void;
}

export const LinkActionsContext = createContext<LinkActions>({});

/** Opens a tapped link. Exported for tests of the tap path. */
export function openLink(target: LinkTarget, actions: LinkActions): void {
  switch (target.kind) {
    case "web":
    case "mail":
      void Linking.openURL(target.href).catch(() => undefined);
      return;
    case "forge":
      if (actions.forge) actions.forge(target);
      else void Linking.openURL(target.handle.web_url).catch(() => undefined);
      return;
    case "context":
      // Every conversation screen handles these; anywhere else the tap says so instead of doing nothing.
      if (actions.context) actions.context(target);
      else
        Alert.alert(
          target.reference.label,
          "Context details open from a thread's conversation, not from here.",
        );
      return;
    case "file":
      // There is no workspace file viewer on the phone; the reference copies its path.
      void copyText(target.path);
      return;
  }
}

interface RenderContext {
  readonly policy: MarkdownPolicy;
  readonly settled: boolean;
  readonly colors: MarkdownColors;
  readonly theme: MobileColors;
  readonly actions: LinkActions;
  readonly variant: TypeRoleName;
}

const HEADING: Record<number, TypeRoleName> = { 1: "title", 2: "headline", 3: "headline" };

function skillText(text: string, key: string, ctx: RenderContext): ReactNode {
  if (ctx.policy === "provider") return text;
  const skills = composerReferences(text).filter((ref) => ref.kind === "skill");
  if (!skills.length) return text;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const ref of skills) {
    parts.push(text.slice(cursor, ref.start));
    parts.push(
      <Text
        key={`${key}s${ref.start}`}
        style={{ color: ctx.colors.link, fontWeight: FONT_WEIGHT.medium }}
        accessibilityLabel={`Skill: ${ref.value}`}
      >
        {`◈ ${ref.label}`}
      </Text>,
    );
    cursor = ref.end;
  }
  parts.push(text.slice(cursor));
  return parts;
}

function linkLabel(target: LinkTarget, text: string): string {
  switch (target.kind) {
    case "context":
      return `◇ ${target.reference.label}`;
    case "file":
      return `▤ ${text}`;
    case "forge":
      // Bare handles show their identifier; labelled ones keep their text.
      return text.startsWith("noli-forge:")
        ? `${target.label} ${target.identifier}`
        : text.startsWith(target.label)
          ? text
          : `${target.label} ${text}`;
    default:
      return text;
  }
}

function inline(
  tokens: readonly Token[] | undefined,
  key: string,
  ctx: RenderContext,
): ReactNode[] {
  return (tokens ?? []).map((token, index) => {
    const id = `${key}.${index}`;
    switch (token.type) {
      case "strong":
        return (
          <Text key={id} style={styles.strong}>
            {inline((token as Tokens.Strong).tokens, id, ctx)}
          </Text>
        );
      case "em":
        return (
          <Text key={id} style={styles.em}>
            {inline((token as Tokens.Em).tokens, id, ctx)}
          </Text>
        );
      case "del":
        return (
          <Text key={id} style={styles.del}>
            {inline((token as Tokens.Del).tokens, id, ctx)}
          </Text>
        );
      case "codespan":
        return (
          <Text
            key={id}
            style={[
              styles.codespan,
              { backgroundColor: ctx.colors.codeBackground, color: ctx.colors.codeText },
            ]}
          >
            {(token as Tokens.Codespan).text}
          </Text>
        );
      case "br":
        return "\n";
      case "link": {
        const link = token as Tokens.Link;
        const text = inlineText(link.tokens) || link.text;
        const target = linkTarget(link.href, ctx.policy, text);
        // An inert link keeps its text and loses its destination.
        if (!target) return <Text key={id}>{inline(link.tokens, id, ctx)}</Text>;
        const label = linkLabel(target, text);
        return (
          <Text
            key={id}
            accessibilityRole="link"
            accessibilityLabel={target.kind === "forge" ? `${target.label}: ${label}` : label}
            accessibilityHint={target.kind === "file" ? "Copies the file path" : undefined}
            onPress={() => openLink(target, ctx.actions)}
            style={[
              styles.link,
              { color: ctx.colors.link },
              target.kind !== "web" && target.kind !== "mail" && styles.reference,
            ]}
          >
            {target.kind === "web" || target.kind === "mail" ? inline(link.tokens, id, ctx) : label}
          </Text>
        );
      }
      case "image": {
        // Images in Markdown are never fetched: a remote URL would leave the
        // paired transport and could carry credentials to a third party.
        const alt = (token as Tokens.Image).text;
        return (
          <Text key={id} style={{ color: ctx.theme.muted }}>
            {`[image${alt ? `: ${alt}` : ""}]`}
          </Text>
        );
      }
      case "html":
        // Raw HTML is never interpreted. A line break keeps its meaning; other tags are dropped.
        return /^<br\s*\/?>$/i.test((token as Tokens.HTML).text.trim()) ? "\n" : null;
      case "escape":
        return (token as Tokens.Escape).text;
      case "text": {
        const text = token as Tokens.Text;
        if (text.tokens?.length) return <Text key={id}>{inline(text.tokens, id, ctx)}</Text>;
        return <Text key={id}>{skillText(text.text, id, ctx)}</Text>;
      }
      default:
        return "text" in token ? String(token.text) : null;
    }
  });
}

function Paragraph({
  children,
  ctx,
  style,
}: {
  readonly children: ReactNode;
  readonly ctx: RenderContext;
  readonly style?: TextStyle;
}) {
  return (
    <AppText variant={ctx.variant} selectable style={style}>
      {children}
    </AppText>
  );
}

/** Strips tags from block HTML for display; the text is shown, never parsed as markup. */
function htmlText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function block(token: Token, key: string, ctx: RenderContext): ReactNode {
  switch (token.type) {
    case "space":
    case "def":
      return null;
    case "heading": {
      const heading = token as Tokens.Heading;
      return (
        <AppText
          key={key}
          variant={HEADING[heading.depth] ?? "body"}
          weight="bold"
          accessibilityRole="header"
          selectable
        >
          {inline(heading.tokens, key, ctx)}
        </AppText>
      );
    }
    case "paragraph":
      return (
        <Paragraph key={key} ctx={ctx}>
          {inline((token as Tokens.Paragraph).tokens, key, ctx)}
        </Paragraph>
      );
    case "text": {
      const text = token as Tokens.Text;
      return (
        <Paragraph key={key} ctx={ctx}>
          {text.tokens ? inline(text.tokens, key, ctx) : skillText(text.text, key, ctx)}
        </Paragraph>
      );
    }
    case "code": {
      const code = token as Tokens.Code;
      return (
        <CodeBlock
          key={key}
          text={code.text}
          language={code.lang}
          diff={code.lang?.split(/\s+/)[0] === "diff"}
          settled={ctx.settled}
        />
      );
    }
    case "blockquote":
      return (
        <View key={key} style={[styles.quote, { borderLeftColor: ctx.colors.quoteRule }]}>
          {blocks((token as Tokens.Blockquote).tokens, key, ctx)}
        </View>
      );
    case "list": {
      const list = token as Tokens.List;
      const start = typeof list.start === "number" ? list.start : 1;
      return (
        <View key={key} style={styles.list} accessibilityRole="list">
          {list.items.map((item, index) => (
            <View key={`${key}.${index}`} style={styles.item}>
              <AppText
                variant={ctx.variant}
                tone={item.task ? (item.checked ? "ok" : "muted") : "text2"}
                style={styles.marker}
                aria-hidden
              >
                {item.task ? (item.checked ? "☑" : "☐") : list.ordered ? `${start + index}.` : "•"}
              </AppText>
              <View
                style={styles.itemBody}
                accessibilityLabel={
                  item.task
                    ? `${item.checked ? "Done" : "Not done"}: ${inlineText(item.tokens)}`
                    : undefined
                }
              >
                {blocks(item.tokens, `${key}.${index}`, ctx, true)}
              </View>
            </View>
          ))}
        </View>
      );
    }
    case "table": {
      const table = token as Tokens.Table;
      const cell = (value: Tokens.TableCell, id: string, header: boolean) => (
        <View key={id} style={[styles.cell, { borderColor: ctx.theme.border }]}>
          <AppText
            variant="footnote"
            weight={header ? "semibold" : "regular"}
            selectable
            style={{ textAlign: value.align ?? "left" }}
          >
            {inline(value.tokens, id, ctx)}
          </AppText>
        </View>
      );
      return (
        <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false}>
          <View style={[styles.table, { borderColor: ctx.theme.border }]}>
            <View style={[styles.row, { backgroundColor: ctx.colors.codeBackground }]}>
              {table.header.map((value, index) => cell(value, `${key}.h${index}`, true))}
            </View>
            {table.rows.map((row, rowIndex) => (
              <View key={`${key}.r${rowIndex}`} style={styles.row}>
                {row.map((value, index) => cell(value, `${key}.r${rowIndex}.${index}`, false))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    }
    case "hr":
      return <View key={key} style={[styles.hr, { backgroundColor: ctx.theme.border }]} />;
    case "html": {
      const text = htmlText((token as Tokens.HTML).text);
      return text ? (
        <Paragraph key={key} ctx={ctx}>
          {text}
        </Paragraph>
      ) : null;
    }
    default:
      return "text" in token ? (
        <Paragraph key={key} ctx={ctx}>
          {String(token.text)}
        </Paragraph>
      ) : null;
  }
}

function blocks(
  tokens: readonly Token[],
  key: string,
  ctx: RenderContext,
  tight = false,
): ReactNode {
  const children = tokens
    .map((token, index) => block(token, `${key}.${index}`, ctx))
    .filter(Boolean);
  return tight ? children : <View style={styles.stack}>{children}</View>;
}

/**
 * One top-level block. A streaming reply re-lexes on every delta, but only
 * the blocks whose source changed re-render (desktop markdown-blocks.ts does
 * the same for HTML): earlier paragraphs and code keep their views.
 */
const Block = memo(
  function Block({ token, ctx }: { readonly token: Token; readonly ctx: RenderContext }) {
    return block(token, "b", ctx);
  },
  (a, b) => a.token.raw === b.token.raw && a.token.type === b.token.type && a.ctx === b.ctx,
);

export interface MarkdownProps {
  readonly source: string;
  readonly policy?: MarkdownPolicy;
  /**
   * False while the text is still streaming: its last block is shown without
   * code highlighting until it settles. Earlier blocks are complete.
   */
  readonly settled?: boolean;
  readonly variant?: TypeRoleName;
  readonly testID?: string;
}

/**
 * Agent Markdown rendered natively (desktop Markdown.svelte). No HTML sink,
 * no web view, nothing executable: raw HTML is inert text, images are not
 * fetched, and links open only on tap and only under `policy`.
 */
export function Markdown({
  source,
  policy = "conversation",
  settled = true,
  variant = "body",
  testID,
}: MarkdownProps) {
  const colors = useMarkdownColors();
  const { colors: theme } = useTheme();
  const actions = use(LinkActionsContext);
  const ctx = useMemo<RenderContext>(
    () => ({ policy, settled: true, colors, theme, actions, variant }),
    [policy, colors, theme, actions, variant],
  );
  const streaming = useMemo<RenderContext>(() => ({ ...ctx, settled: false }), [ctx]);
  const large = source.length > LARGE_TEXT_CHARS;
  // Text still streaming changes on every delta: lexed fresh, never kept in the shared cache.
  const tokens = useMemo(
    () => (large ? [] : lexMarkdown(source, { cache: settled })),
    [source, large, settled],
  );
  if (large) {
    // Too large to lay out as Markdown at once: plain text in chunks (desktop LargeText).
    return (
      <View style={styles.stack} testID={testID}>
        {textChunks(source).map((chunk, index) => (
          <AppText key={index} variant={variant} selectable>
            {chunk}
          </AppText>
        ))}
      </View>
    );
  }
  let last = tokens.length - 1;
  while (last >= 0 && tokens[last]!.type === "space") last--;
  return (
    <View style={styles.stack} testID={testID}>
      {tokens.map((token, index) =>
        token.type === "space" || token.type === "def" ? null : (
          <Block key={index} token={token} ctx={settled || index < last ? ctx : streaming} />
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: SPACE.sm },
  strong: { fontWeight: FONT_WEIGHT.bold },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through" },
  codespan: {
    fontFamily: MONO.fontFamily,
    fontSize: TYPE_SCALE.footnote.fontSize,
  },
  link: { textDecorationLine: "underline" },
  reference: { textDecorationLine: "none", fontWeight: FONT_WEIGHT.medium },
  quote: { borderLeftWidth: 3, paddingLeft: SPACE.sm, gap: SPACE.xs },
  list: { gap: SPACE.xxs },
  item: { flexDirection: "row", gap: SPACE.xs },
  marker: { minWidth: 16, textAlign: "right" },
  itemBody: { flex: 1, gap: SPACE.xs },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: "hidden" },
  row: { flexDirection: "row" },
  cell: {
    minWidth: 96,
    maxWidth: 260,
    paddingHorizontal: SPACE.xs,
    paddingVertical: SPACE.xxs,
    borderWidth: StyleSheet.hairlineWidth,
  },
  hr: { height: StyleSheet.hairlineWidth },
});
