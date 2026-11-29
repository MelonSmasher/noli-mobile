import type { AccountView, Dimension, ProviderKind, UsageRow } from "@melonsmasher/noli-contracts";
import { modelMarkLabel } from "@melonsmasher/noli-presentation/brand";

/** What an account row needs from gateway account metadata. */
export type BreakdownAccount = Pick<AccountView, "id" | "provider" | "provider_label">;

/** How one breakdown row reads: its shown name, its provider, and the mark beside it. */
export interface RowIdentity {
  /** The friendly name shown on the row. */
  readonly title: string;
  /**
   * The provider shown under an account's name or spoken with it; null when
   * the row has none to show (models, providers, undispatched requests).
   */
  readonly provider: string | null;
  /** Provider family or maker key for `ProviderBadge`; null draws no mark. */
  readonly icon: string | null;
  /** The row's spoken name: the title, with the account's provider. */
  readonly spoken: string;
}

/** Provider families by name (desktop gateway provider names). */
export const PROVIDER_NAMES: Readonly<Record<ProviderKind, string>> = {
  anthropic: "Anthropic",
  open_ai: "OpenAI",
  gemini: "Google Gemini",
  xai: "xAI",
  kimi: "Kimi",
  meta: "Meta",
  devin: "Devin",
  opencode: "OpenCode",
  opencode_go: "OpenCode Go",
  cursor: "Cursor",
  open_ai_compatible: "OpenAI-compatible",
};

/** Said beside an account the gateway reports no provider for. */
export const PROVIDER_UNAVAILABLE = "Provider unavailable";

/** The ledger's label for requests that never reached an account (key ""). */
const NOT_DISPATCHED = "Not dispatched";

/** Each maker word as the maker writes it. */
const MAKER_WORDS: Readonly<Record<string, string>> = {
  claude: "Claude",
  gpt: "GPT",
  gemini: "Gemini",
  grok: "Grok",
  kimi: "Kimi",
  llama: "Llama",
};

/** Parameter counts (`70b`, `8x7b`, `a3b`) read in capitals. */
const SIZE = /^(?:\d+x)?a?\d+(?:\.\d+)?[kmbt]$/i;
/** A version part of an id like `claude-opus-5-5`: one or two digits. */
const VERSION_PART = /^\d{1,2}$/;

function isProviderKind(key: string): key is ProviderKind {
  return Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, key);
}

function spoken(title: string, provider: string | null): string {
  return provider ? `${title}, ${provider}` : title;
}

/**
 * A model id read as words: `claude-opus-5-5` → `Claude Opus 5.5`,
 * `gpt-6.1-sol` → `GPT 6.1 Sol`. The shared maker detection chooses the
 * mark. Unknown model ids still read as words, without inventing a maker;
 * already readable labels and aliases stay unchanged.
 */
export function modelIdentity(row: Pick<UsageRow, "key" | "label">): RowIdentity {
  const raw = row.label.trim() || row.key.trim();
  if (!raw) return { title: "Unknown model", provider: null, icon: null, spoken: "Unknown model" };
  // `vendor/model` ids name the model after the last slash.
  const name = raw.slice(raw.lastIndexOf("/") + 1);
  const { mark } = modelMarkLabel(name);
  if (!mark && !/[_-]/.test(raw)) {
    return { title: raw, provider: null, icon: null, spoken: raw };
  }
  const words: string[] = [];
  let version = false;
  let date = false;
  for (const token of (mark ? name : raw).split(/[\s_-]+/).filter(Boolean)) {
    if (/^\d{4,}$/.test(token)) date = true;
    if (version && VERSION_PART.test(token)) {
      words[words.length - 1] += `.${token}`;
      continue;
    }
    version = !date && VERSION_PART.test(token);
    const maker = words.length === 0 ? MAKER_WORDS[token.toLowerCase()] : undefined;
    words.push(
      maker ??
        (SIZE.test(token)
          ? token.toUpperCase()
          : /^[a-z]/.test(token)
            ? token.charAt(0).toUpperCase() + token.slice(1)
            : token),
    );
  }
  const title = words.join(" ");
  return { title, provider: null, icon: mark, spoken: title };
}

/** A provider family by its name; an unknown family keeps the ledger's label. */
export function providerIdentity(row: Pick<UsageRow, "key" | "label">): RowIdentity {
  const key = row.key.trim();
  if (isProviderKind(key)) {
    const title = PROVIDER_NAMES[key];
    return { title, provider: null, icon: key, spoken: title };
  }
  const title = row.label.trim() || key || NOT_DISPATCHED;
  // An unknown family draws no mark: an alias is never taken for a company.
  return { title, provider: null, icon: null, spoken: title };
}

/**
 * An account by its ledger key, the account id: the same email on two
 * providers stays two accounts. Without the gateway's metadata for that id the
 * provider reads as unavailable; it is never inferred from the email.
 */
export function accountIdentity(
  row: Pick<UsageRow, "key" | "label">,
  accounts: readonly BreakdownAccount[] | undefined,
): RowIdentity {
  if (!row.key) {
    const title = row.label.trim() || NOT_DISPATCHED;
    return { title, provider: null, icon: null, spoken: title };
  }
  const title = row.label.trim() || row.key;
  const account = accounts?.find((item) => item.id === row.key);
  if (!account) {
    return {
      title,
      provider: PROVIDER_UNAVAILABLE,
      icon: null,
      spoken: spoken(title, PROVIDER_UNAVAILABLE.toLowerCase()),
    };
  }
  const provider =
    account.provider_label.trim() || PROVIDER_NAMES[account.provider] || PROVIDER_UNAVAILABLE;
  return { title, provider, icon: account.provider, spoken: spoken(title, provider) };
}

/** How a row of the given breakdown reads; projects keep the ledger's label. */
export function rowIdentity(
  dimension: Dimension,
  row: Pick<UsageRow, "key" | "label">,
  accounts?: readonly BreakdownAccount[],
): RowIdentity {
  switch (dimension) {
    case "model":
      return modelIdentity(row);
    case "provider":
      return providerIdentity(row);
    case "account":
      return accountIdentity(row, accounts);
    default:
      return { title: row.label, provider: null, icon: null, spoken: row.label };
  }
}
