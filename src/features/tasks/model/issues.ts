import type { ForgeIssuePage, ForgeIssueQuery, ForgeKind } from "@melonsmasher/noli-contracts";

/** Issues per page the server returns (`forge_issues.rs:6`). */
export const ISSUES_PER_PAGE = 50;
/** The last page the server serves (`forge_issues.rs:7`, `ForgeIssueRead::List` 1..=20). */
export const ISSUE_PAGE_LIMIT = 20;

export type IssueState = "open" | "closed" | "all";

// GitHub qualifiers, outside quoted strings (desktop `tasks-browser.ts`).
const QUALIFIER = /(?:[^\s"']|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+/g;

/**
 * The list query for one state filter and the search text (desktop
 * `defaultIssueQuery` / `withIssueState`): most recently updated first;
 * GitHub search text may carry its own qualifiers, but the state control
 * replaces any state qualifier in it.
 */
export function issueQuery(
  provider: ForgeKind,
  state: IssueState,
  search: string,
): ForgeIssueQuery {
  const text = search.trim();
  if (provider === "gitlab") {
    return {
      provider,
      search: text,
      state: state === "open" ? "opened" : state,
      labels: [],
      milestone: null,
      assignee_id: null,
      author_id: null,
      confidential: null,
      order_by: "updated_at",
      sort: "desc",
    };
  }
  const tokens = (text.match(QUALIFIER) ?? []).filter(
    (token) => !/^(?:is|state):(open|closed)$/.test(token),
  );
  if (state !== "all") tokens.unshift(`is:${state}`);
  return { provider: "github", qualifiers: tokens.join(" ") };
}

/**
 * The notice under the list once the server's page limit is reached: at most
 * 20 pages of 50 are browsable; narrower filters reach the rest.
 */
export function issueLimitNotice(page: number, value: ForgeIssuePage): string | null {
  if (page >= ISSUE_PAGE_LIMIT && (value.next_page != null || value.truncated)) {
    return `Showing the first ${ISSUE_PAGE_LIMIT * ISSUES_PER_PAGE} issues. Search or filter to find others.`;
  }
  if (value.truncated && value.next_page == null) {
    return "The forge stopped listing here. Search or filter to find others.";
  }
  return null;
}

/** The next page to offer, never past the server's limit. */
export function nextIssuePage(value: ForgeIssuePage): number | null {
  const next = value.next_page ?? null;
  return next !== null && next <= ISSUE_PAGE_LIMIT ? next : null;
}
