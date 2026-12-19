/**
 * What agent HTML may load on the phone: the paired machine that serves it, which is the page's
 * own origin, and inline `data:` and `blob:` sources. Anything from another host is also a
 * tracking beacon (section 10.1 of .noli-port/PORT-PLAN.md).
 */
const LOCAL_RESOURCE_POLICY = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'self' 'unsafe-inline' data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** Puts the policy first, after any doctype, so it governs every load the document makes. */
export function withLocalResourcePolicy(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${LOCAL_RESOURCE_POLICY}">`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0];
  return doctype === undefined ? meta + html : doctype + meta + html.slice(doctype.length);
}
