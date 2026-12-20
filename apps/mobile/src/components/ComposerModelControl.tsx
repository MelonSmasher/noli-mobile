import type { ModelSelection, ProviderDriverKind } from "@noli/contracts";
import { useGT, useMessages } from "gt-react-native";
import {
  buildTraitsTriggerDisplay,
  getPromptControlledTraits,
} from "@noli/client-runtime/model-traits";
import { View } from "react-native";
import type { ModelOption } from "../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../lib/providerOptions";
import { AppText as Text } from "./ui/AppText";
import { ComposerInlineControl } from "./ComposerToolbar";
import { ProviderIcon, ProviderInstanceIcon, providerInstanceNameLabel } from "./ProviderIcon";
import { SymbolView } from "./ui/AppSymbol";

export function ComposerModelControl(props: {
  readonly modelOption: ModelOption | null;
  readonly selection: ModelSelection | null;
  readonly provider: ProviderDriverKind | undefined;
  readonly reportedSelection?: ModelSelection | null | undefined;
  readonly prompt: string;
  readonly surfaceColor: string;
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly iconOnly?: boolean;
  /** Auto chooses the model: the chip says so, with no model or effort of its own. */
  readonly auto?: boolean;
  /** The next message plans first; the chip names it after the effort, as on the desktop. */
  readonly planFirst?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  if (props.auto) {
    const auto = gt({ context: "model picker choice where the server chooses the model" })`Auto`;
    return (
      <ComposerInlineControl
        accessibilityLabel={`${gt`Model and reasoning settings`}, ${auto}`}
        size={props.size}
        disabled={props.disabled}
        emphasized
        renderIcon={(size) => (
          <SymbolView name="wand.and.stars" size={size} tintColorClassName="accent-icon" />
        )}
        label={auto}
        iconOnly={props.iconOnly}
        maxWidth="100%"
        onPress={props.onPress}
      />
    );
  }
  const descriptors = resolveProviderOptionDescriptors({
    capabilities: props.modelOption?.capabilities,
    selections: props.selection?.options,
  });
  const promptTraits = getPromptControlledTraits(descriptors, props.prompt);
  const traitsSummary = props.provider
    ? buildTraitsTriggerDisplay(
        {
          descriptors,
          primarySelectDescriptorId: promptTraits.primarySelectDescriptor?.id ?? null,
          ultrathinkPromptControlled: promptTraits.ultrathinkPromptControlled,
          modelSelection: props.selection,
          reportedModelSelection: props.reportedSelection,
        },
        m,
      ).label
    : "";
  const summary = [traitsSummary, props.planFirst ? gt`Plan first` : null]
    .filter(Boolean)
    .join(", ");
  const badge = props.modelOption?.providerBadge;
  const label = props.modelOption?.label ?? props.selection?.model ?? gt`Choose model`;
  const providerNameLabel = badge
    ? providerInstanceNameLabel({
        provider: props.modelOption?.providerDriver,
        iconUrl: props.modelOption?.providerIconUrl,
        displayName: badge.displayName,
        showBadge: badge.showBadge,
      })
    : null;
  const shortLabel = props.modelOption?.shortName ?? label;
  const suffixLine = providerNameLabel
    ? `${shortLabel}${summary ? ` · ${summary}` : ""}`
    : summary || null;
  const suffixText =
    suffixLine === null ? null : (
      <Text
        className={
          props.size === "large" ? "text-sm text-foreground-muted" : "text-xs text-foreground-muted"
        }
        numberOfLines={1}
      >
        {suffixLine}
      </Text>
    );
  return (
    <ComposerInlineControl
      accessibilityLabel={[
        gt`Model and reasoning settings`,
        label,
        badge?.showBadge ? badge.displayName : null,
        summary,
      ]
        .filter(Boolean)
        .join(", ")}
      size={props.size}
      disabled={props.disabled}
      emphasized
      renderIcon={(size) =>
        badge?.showBadge ? (
          <ProviderInstanceIcon
            iconUrl={props.modelOption?.providerIconUrl}
            provider={props.modelOption?.providerDriver}
            displayName={badge.displayName}
            accentColor={badge.accentColor}
            showBadge
            surfaceColor={props.surfaceColor}
            size={size}
          />
        ) : (
          <ProviderIcon
            iconUrl={props.modelOption?.providerIconUrl}
            provider={props.modelOption?.providerDriver}
            size={size}
          />
        )
      }
      label={providerNameLabel ?? shortLabel}
      labelEllipsizeMode={providerNameLabel ? "middle" : undefined}
      iconOnly={props.iconOnly}
      iconOnlyMark={
        props.planFirst ? (
          <SymbolView
            name="checklist"
            size={props.size === "large" ? 14 : 12}
            tintColorClassName="accent-icon"
          />
        ) : undefined
      }
      suffixWidth={providerNameLabel ? 96 : undefined}
      suffix={
        suffixText === null ? undefined : props.planFirst ? (
          // The mark leads, so a cut-off line still shows the next message plans first.
          <View className="min-w-0 flex-row items-center gap-1">
            <SymbolView
              name="checklist"
              size={props.size === "large" ? 14 : 12}
              tintColorClassName="accent-icon"
            />
            <View className="min-w-0 shrink">{suffixText}</View>
          </View>
        ) : (
          suffixText
        )
      }
      maxWidth="100%"
      onPress={props.onPress}
    />
  );
}
