import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";

import { m } from "../../../../i18n/messages";

const OPEN_VSX_ERROR_CODES = [
  "destination",
  "unreachable",
  "timeout",
  "unavailable",
  "details-unavailable",
  "response-too-large",
  "response-unreadable",
  "package-too-large",
  "checksum-mismatch",
  "archive-unreadable",
  "manifest-missing",
  "manifest-mismatch",
  "license-unsupported",
  "no-themes",
  "too-many-themes",
  "theme-invalid",
  "theme-missing",
  "no-background",
  "path-unsafe",
  "path-escapes",
  "include-too-deep",
  "save-failed",
] as const;

export type OpenVsxErrorCode = (typeof OPEN_VSX_ERROR_CODES)[number];

/** An Open VSX request or package that was refused; `detail` names the file, for logs. */
export class OpenVsxError extends Schema.TaggedError<OpenVsxError>()("OpenVsxError", {
  code: Schema.Literals(OPEN_VSX_ERROR_CODES),
  detail: Schema.optional(Schema.String),
}) {
  override get message(): string {
    return this.detail ? `${this.code}: ${this.detail}` : this.code;
  }
}

export const isOpenVsxError = Schema.is(OpenVsxError);

/** The 0.1 core's wording for each refusal, keyed by code so it can be translated. */
const ERROR_MESSAGES: Readonly<Record<OpenVsxErrorCode, () => string>> = {
  destination: () => m(msg("Open VSX pointed to a server Noli does not contact.")),
  unreachable: () => m(msg("Open VSX is unreachable.")),
  timeout: () => m(msg("Open VSX took too long to respond.")),
  unavailable: () => m(msg("Open VSX could not provide that file.")),
  "details-unavailable": () => m(msg("Open VSX theme details are unavailable right now.")),
  "response-too-large": () => m(msg("Open VSX returned an unexpectedly large response.")),
  "response-unreadable": () => m(msg("Open VSX returned an unreadable response.")),
  "package-too-large": () => m(msg("The theme package is over the 20 MB limit.")),
  "checksum-mismatch": () => m(msg("That theme package failed its integrity check.")),
  "archive-unreadable": () => m(msg("That theme package could not be opened.")),
  "manifest-missing": () => m(msg("That theme package has no readable manifest.")),
  "manifest-mismatch": () => m(msg("That package does not match the selected theme.")),
  "license-unsupported": () =>
    m(msg("That package does not have a supported open-source license.")),
  "no-themes": () => m(msg("That extension has no compatible color themes.")),
  "too-many-themes": () => m(msg("That extension contains too many theme variants.")),
  "theme-invalid": () => m(msg("A color theme in that extension is not valid.")),
  "theme-missing": () => m(msg("A color theme is missing from that package.")),
  "no-background": () => m(msg("A theme has no editor background to build a palette from.")),
  "path-unsafe": () => m(msg("A theme path is not a safe relative path.")),
  "path-escapes": () => m(msg("A theme path escapes the extension package.")),
  "include-too-deep": () => m(msg("Theme includes are nested too deeply.")),
  "save-failed": () => m(msg("The theme could not be saved on this device.")),
};

/** Text for an Open VSX failure, or `fallback` for anything else. */
export function openVsxErrorMessage(cause: unknown, fallback: () => string): string {
  return isOpenVsxError(cause) ? ERROR_MESSAGES[cause.code]() : fallback();
}
