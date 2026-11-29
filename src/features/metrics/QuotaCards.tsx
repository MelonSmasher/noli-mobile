import type {
  AccountQuotaView,
  AccountView,
  ProviderKind,
  RateLimitView,
} from "@melonsmasher/noli-contracts";
import { resetsIn } from "@melonsmasher/noli-presentation/metrics";
import { StyleSheet, View } from "react-native";

import { ProviderMark, type ProviderMarkName } from "../../brand";
import { AppText } from "../../ui/AppText";
import { Card } from "../../ui/Card";
import { RADII, SPACE } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { accountPlanLabel, lastKnown, relativeAge } from "./format";
import {
  creditAmount,
  creditFreshness,
  distinctAccounts,
  quotaEstimate,
  quotaFill,
  quotaFreshness,
  quotaInvalidReason,
  quotaReset,
  reportedCredits,
} from "./quota";
import { claudeSubscription, claudeWindows, rateLimitSummary, usageLimited } from "./rate-limit";

const USED = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const RATE = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });

/** One mark per company; providers without a mark show none. */
const MARK: Partial<Record<ProviderKind, ProviderMarkName>> = {
  anthropic: "anthropic",
  open_ai: "openai",
  gemini: "gemini",
  xai: "grok",
  kimi: "kimi",
  meta: "meta",
  devin: "devin",
  opencode: "opencode",
  opencode_go: "opencode",
  cursor: "cursor",
};

export interface QuotaCardsProps {
  readonly accounts: readonly AccountQuotaView[];
  /** Read-only account status from the same machine that answered the quota page. */
  readonly accountStates?: readonly Pick<
    AccountView,
    "id" | "provider" | "kind" | "label" | "status"
  >[];
  /** Plan limits (Usage) or credits (Costs). */
  readonly kind: "limits" | "credits";
  /** The current time: ages, resets and estimates always run against it. */
  readonly now: number;
  /** When the cards come from a saved page, when it was saved: each card is labelled last-known. */
  readonly lastKnownMs?: number | null;
}

/**
 * Provider-reported plan limits or credits, per account (desktop
 * `QuotaWindows.svelte` / `CreditBalances.svelte`). Each window shows its
 * reset and when it was observed; a stale or offline report reads as stale
 * with its age, never as zero or stopped. Shared accounts count once.
 */
export function QuotaCards({
  accounts,
  accountStates = [],
  kind,
  now,
  lastKnownMs = null,
}: QuotaCardsProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const cards = distinctAccounts(accounts).filter((account) =>
    kind === "credits" ? reportedCredits(account.credits).length > 0 : true,
  );
  if (!cards.length) {
    return (
      <AppText variant="footnote" tone="muted" testID={`metrics.${kind}.none`}>
        {kind === "credits"
          ? "No provider has reported a credit balance."
          : "No provider has reported plan limits."}
      </AppText>
    );
  }
  return (
    <View style={styles.cards}>
      {cards.map((account, index) => {
        const mark = account.provider ? MARK[account.provider] : undefined;
        const claude = claudeSubscription(account.provider, account.kind);
        const windows = claude ? claudeWindows(account.windows) : account.windows;
        const status = reportedAccountStatus(account, accountStates);
        const rejected = usageLimited(account.rate_limit, now);
        const limited = claude && (rejected || status?.status === "limit_reached");
        const limitReset = rejected
          ? account.rate_limit?.resets_ms
          : status?.status === "limit_reached"
            ? status.resets_ms
            : null;
        return (
          <Card key={index} testID={`metrics.${kind}.account`}>
            <View
              style={styles.head}
              accessible
              accessibilityLabel={`${account.provider_label}, ${account.account_label}`}
            >
              {mark ? <ProviderMark name={mark} size={22} color={colors.text2} /> : null}
              <View style={styles.identity}>
                <AppText variant="footnote" weight="semibold" numberOfLines={2}>
                  {account.account_label}
                </AppText>
                <AppText variant="caption" tone="muted">
                  {accountPlanLabel(account.plan, account.kind)}
                </AppText>
              </View>
            </View>
            {lastKnownMs !== null ? (
              <AppText variant="caption" tone="warn" testID="metrics.quota.lastKnown">
                {lastKnown(lastKnownMs, now)}
              </AppText>
            ) : null}
            {kind === "limits" && claude && account.rate_limit ? (
              <RateLimitStatus view={account.rate_limit} now={now} />
            ) : null}
            {kind === "limits" ? (
              windows.length ? (
                windows.map((window) => {
                  const reason = quotaInvalidReason(window, now);
                  const current = reason === null;
                  const used = window.used_percent;
                  const high = used != null && used >= 85;
                  return (
                    <View key={window.label} style={styles.window} testID="metrics.quota.window">
                      <View style={styles.line}>
                        <AppText variant="label" weight="medium" style={styles.grow}>
                          {window.label}
                        </AppText>
                        <AppText variant="label" tone="text2">
                          {used == null ? "Usage unknown" : `${USED.format(used)}% used`}
                        </AppText>
                      </View>
                      <View
                        style={[
                          styles.track,
                          used == null ? styles.unknownTrack : styles.knownTrack,
                        ]}
                        aria-hidden
                      >
                        {used == null ? null : (
                          <View
                            style={[
                              styles.fill,
                              {
                                width: `${quotaFill(window)}%`,
                                backgroundColor: !current
                                  ? colors.muted
                                  : high
                                    ? colors.warn
                                    : colors.info,
                              },
                            ]}
                          />
                        )}
                      </View>
                      <AppText variant="caption" tone="text2" testID="metrics.quota.reset">
                        {quotaReset(window, reason, now)}
                      </AppText>
                      <AppText
                        variant="caption"
                        tone={current && used != null && used >= 100 ? "warn" : "text2"}
                        testID="metrics.quota.depletion"
                      >
                        {quotaEstimate(window, reason, now)}
                      </AppText>
                      {current && used != null && window.burn_rate_percent_per_hour != null ? (
                        <AppText variant="caption" tone="muted">
                          {`Observed burn · ${RATE.format(window.burn_rate_percent_per_hour)}% of quota/h`}
                        </AppText>
                      ) : null}
                      <AppText
                        variant="caption"
                        tone={current ? "muted" : "warn"}
                        testID="metrics.quota.freshness"
                      >
                        {quotaFreshness(window, reason, now)}
                      </AppText>
                    </View>
                  );
                })
              ) : !claude || !account.rate_limit ? (
                <AppText variant="caption" tone="muted">
                  Provider quota not reported.
                </AppText>
              ) : null
            ) : (
              reportedCredits(account.credits).map((credit) => (
                <View key={credit.label} style={styles.window} testID="metrics.credit">
                  <View style={styles.line}>
                    <AppText variant="label" weight="medium" style={styles.grow}>
                      {credit.label}
                    </AppText>
                    {credit.balance != null ? (
                      <AppText
                        variant="label"
                        tone="text2"
                      >{`${creditAmount(credit.balance, credit.unit)} remaining`}</AppText>
                    ) : null}
                  </View>
                  <AppText variant="caption" tone="muted">
                    {[
                      credit.used != null
                        ? `Used · ${creditAmount(credit.used, credit.unit)}`
                        : null,
                      credit.limit != null
                        ? `Limit · ${creditAmount(credit.limit, credit.unit)}`
                        : null,
                      credit.unlimited === true ? "Unlimited" : null,
                      credit.enabled != null ? (credit.enabled ? "Enabled" : "Disabled") : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </AppText>
                  <AppText variant="caption" tone={credit.stale ? "warn" : "muted"}>
                    {creditFreshness(credit, now)}
                  </AppText>
                </View>
              ))
            )}
            {kind === "limits" && limited ? (
              <View style={styles.window} testID="metrics.quota.limited">
                <AppText variant="caption" tone="warn">
                  {`Limit reached${limitReset == null ? "" : ` · ${limitReset <= now ? "Reported reset time passed" : resetsIn(limitReset, now)}`}`}
                </AppText>
                <AppText variant="caption" tone="muted">
                  Use Check now in Noli on a computer to recheck early.
                </AppText>
              </View>
            ) : null}
          </Card>
        );
      })}
    </View>
  );
}

/** Older quota replies lack an id: only an unambiguous same-provider account can supply status. */
function reportedAccountStatus(
  account: AccountQuotaView,
  states: NonNullable<QuotaCardsProps["accountStates"]>,
) {
  if (account.account_id) return states.find((state) => state.id === account.account_id)?.status;
  let found: AccountView["status"] | undefined;
  for (const state of states) {
    if (
      state.provider !== account.provider ||
      state.kind !== account.kind ||
      state.label !== account.account_label
    )
      continue;
    if (found) return undefined;
    found = state.status;
  }
  return found;
}

/** Desktop RateLimitStatus: invalid reports keep their wording but never current reset/detail claims. */
function RateLimitStatus({ view, now }: { readonly view: RateLimitView; readonly now: number }) {
  const styles = useStyles();
  const summary = rateLimitSummary(view, now);
  const reset = (at: number | null | undefined, label: string) =>
    at == null || summary.invalid
      ? null
      : at <= now
        ? `${label} reset time passed`
        : `${label} · ${resetsIn(at, now)}`;
  const reason = summary.invalid;
  const prefix =
    reason === "reset_elapsed"
      ? "Awaiting update after reset · "
      : reason === "observation_future"
        ? "Observation clock mismatch · "
        : reason
          ? "Stale observation · "
          : "";
  const age =
    view.observed_ms <= 0
      ? "time not reported"
      : now - view.observed_ms < 60_000
        ? "just now"
        : `${relativeAge(view.observed_ms, now)} ago`;
  const limitReset = reset(view.resets_ms, "Limit reset");
  const extraReset = reset(view.overage_resets_ms, "Extra usage reset");
  return (
    <View
      style={styles.window}
      testID="metrics.rateLimit"
      accessibilityLabel="Provider-reported rate-limit status"
    >
      {summary.status ? (
        <View style={styles.statusLine}>
          <AppText
            variant="caption"
            weight="medium"
            tone={summary.invalid ? "muted" : view.status === "rejected" ? "warn" : "text"}
            testID="metrics.rateLimit.status"
          >
            {summary.status}
          </AppText>
          {summary.claim ? (
            <AppText variant="caption" tone="text2">
              {summary.claim}
            </AppText>
          ) : null}
        </View>
      ) : null}
      {limitReset ? (
        <AppText variant="caption" tone="muted" testID="metrics.rateLimit.reset">
          {limitReset}
        </AppText>
      ) : null}
      {summary.overage ? (
        <AppText variant="caption" tone="muted" testID="metrics.rateLimit.overage">
          {summary.overage}
        </AppText>
      ) : null}
      {extraReset ? (
        <AppText variant="caption" tone="muted">
          {extraReset}
        </AppText>
      ) : null}
      {!summary.invalid
        ? summary.details.map((detail) => (
            <AppText key={detail} variant="caption" tone="muted">
              {detail}
            </AppText>
          ))
        : null}
      <AppText
        variant="caption"
        tone={summary.invalid ? "warn" : "muted"}
        testID="metrics.rateLimit.freshness"
      >
        {`${prefix}Reported by response headers ${age}`}
      </AppText>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    cards: { gap: SPACE.sm },
    head: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, marginBottom: SPACE.xs },
    identity: { flex: 1, gap: 2 },
    window: { gap: 3, paddingTop: SPACE.xs },
    line: { flexDirection: "row", alignItems: "baseline", gap: SPACE.sm },
    statusLine: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: SPACE.xs },
    grow: { flex: 1 },
    track: { height: 4, borderRadius: RADII.pill, overflow: "hidden", marginVertical: 3 },
    knownTrack: { backgroundColor: colors.groupedSection },
    unknownTrack: { borderWidth: 1, borderStyle: "dashed", borderColor: colors.borderStrong },
    fill: { height: "100%" },
  }),
);
