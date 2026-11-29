import {
  accountIdentity,
  modelIdentity,
  providerIdentity,
  rowIdentity,
  type BreakdownAccount,
} from "./breakdown-identity";

const raw = (key: string, label = key) => ({ key, label });

describe("model rows", () => {
  it.each([
    ["claude-opus-5-5", "Claude Opus 5.5", "anthropic"],
    ["claude-haiku-5-5", "Claude Haiku 5.5", "anthropic"],
    ["claude-fable-5-1", "Claude Fable 5.1", "anthropic"],
    ["gpt-6.1-sol", "GPT 6.1 Sol", "openai"],
    ["GPT-6.1-Sol", "GPT 6.1 Sol", "openai"],
    ["gpt-6-astra", "GPT 6 Astra", "openai"],
    ["gpt-6-luna", "GPT 6 Luna", "openai"],
    ["gemini-3-pro", "Gemini 3 Pro", "gemini"],
    ["anthropic/claude-opus-5-5", "Claude Opus 5.5", "anthropic"],
    ["gpt-4o-2024-08-06", "GPT 4o 2024 08 06", "openai"],
    ["gpt-4.1-2025-04-14", "GPT 4.1 2025 04 14", "openai"],
  ])("reads %s as %s with the maker's mark", (id, title, icon) => {
    expect(modelIdentity(raw(id))).toEqual({ title, provider: null, icon, spoken: title });
  });

  it("makes an unknown model id readable without guessing its company", () => {
    expect(modelIdentity(raw("mystery-model-v2"))).toEqual({
      title: "Mystery Model V2",
      provider: null,
      icon: null,
      spoken: "Mystery Model V2",
    });
    // An alias a channel uses is not a maker's word.
    expect(modelIdentity(raw("o3")).icon).toBeNull();
    expect(modelIdentity(raw("openrouter/auto")).icon).toBeNull();
  });

  it("names a model with no id unknown", () => {
    expect(modelIdentity(raw("", "")).title).toBe("Unknown model");
  });
});

describe("provider rows", () => {
  it.each([
    ["anthropic", "Anthropic"],
    ["open_ai", "OpenAI"],
    ["gemini", "Google Gemini"],
    ["xai", "xAI"],
    ["opencode_go", "OpenCode Go"],
    ["open_ai_compatible", "OpenAI-compatible"],
  ])("names %s %s with its own mark", (key, title) => {
    expect(providerIdentity(raw(key))).toEqual({ title, provider: null, icon: key, spoken: title });
  });

  it("leaves undispatched and unknown providers unmarked", () => {
    expect(providerIdentity(raw("", "Not dispatched"))).toEqual({
      title: "Not dispatched",
      provider: null,
      icon: null,
      spoken: "Not dispatched",
    });
    expect(providerIdentity(raw("", ""))).toMatchObject({ title: "Not dispatched", icon: null });
    expect(providerIdentity(raw("google"))).toMatchObject({ title: "google", icon: null });
  });
});

describe("account rows", () => {
  const accounts: BreakdownAccount[] = [
    { id: "acct-claude", provider: "anthropic", provider_label: "Anthropic" },
    { id: "acct-codex", provider: "open_ai", provider_label: "OpenAI" },
  ];

  it("keys the provider by account id, so one email on two providers stays two", () => {
    expect(accountIdentity(raw("acct-claude", "me@example.com"), accounts)).toEqual({
      title: "me@example.com",
      provider: "Anthropic",
      icon: "anthropic",
      spoken: "me@example.com, Anthropic",
    });
    expect(accountIdentity(raw("acct-codex", "me@example.com"), accounts)).toEqual({
      title: "me@example.com",
      provider: "OpenAI",
      icon: "open_ai",
      spoken: "me@example.com, OpenAI",
    });
  });

  it("never matches an account by its email", () => {
    expect(accountIdentity(raw("me@example.com"), accounts).provider).toBe("Provider unavailable");
  });

  it("says the provider is unavailable without the gateway's metadata", () => {
    const expected = {
      title: "me@example.com",
      provider: "Provider unavailable",
      icon: null,
      spoken: "me@example.com, provider unavailable",
    };
    expect(accountIdentity(raw("acct-gone", "me@example.com"), accounts)).toEqual(expected);
    expect(accountIdentity(raw("acct-claude", "me@example.com"), undefined)).toEqual(expected);
  });

  it("falls back to the family name when the gateway gives no label", () => {
    const bare: BreakdownAccount[] = [{ id: "a", provider: "gemini", provider_label: " " }];
    expect(accountIdentity(raw("a", "me@example.com"), bare).provider).toBe("Google Gemini");
  });

  it("gives undispatched requests no provider", () => {
    expect(accountIdentity(raw("", "Not dispatched"), accounts)).toEqual({
      title: "Not dispatched",
      provider: null,
      icon: null,
      spoken: "Not dispatched",
    });
  });
});

describe("rowIdentity", () => {
  it("routes by dimension and leaves projects as the ledger labels them", () => {
    expect(rowIdentity("model", raw("claude-opus-5-5")).title).toBe("Claude Opus 5.5");
    expect(rowIdentity("provider", raw("open_ai")).title).toBe("OpenAI");
    expect(rowIdentity("account", raw("acct-x", "x@example.com")).provider).toBe(
      "Provider unavailable",
    );
    expect(rowIdentity("project", raw("p1", "claude-opus-5-5"))).toEqual({
      title: "claude-opus-5-5",
      provider: null,
      icon: null,
      spoken: "claude-opus-5-5",
    });
  });
});
