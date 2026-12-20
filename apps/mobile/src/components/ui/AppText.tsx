import {
  Platform,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputInstance,
  type TextInputProps as RNTextInputProps,
  type TextProps as RNTextProps,
} from "react-native";

import { androidHyphenation, MOBILE_TEXT_CLASSES, styleFontFamily } from "../../lib/typography";

import { cn } from "../../lib/cn";

export type AppTextProps = RNTextProps & {
  readonly className?: string;
  readonly textRole?: keyof typeof MOBILE_TEXT_CLASSES;
};

// Headings are short, so balancing their lines costs little; body paragraphs keep their shape.
const BALANCED_ROLES = new Set<AppTextProps["textRole"]>([
  "headline",
  "title",
  "largeTitle",
  "display",
]);

export function AppText({ className, textRole, ...props }: AppTextProps) {
  return (
    <RNText
      // Without hyphenation, Android breaks a word too long for its line at any letter. With it, it
      // may also hyphenate an ordinary word where that evens out the lines.
      android_hyphenationFrequency={
        // Worked out only where it applies: AppText draws most of the thread feed.
        Platform.OS === "android"
          ? androidHyphenation(className, styleFontFamily(props.style))
          : undefined
      }
      textBreakStrategy={BALANCED_ROLES.has(textRole) ? "balanced" : undefined}
      className={cn(
        "font-sans text-foreground",
        textRole && MOBILE_TEXT_CLASSES[textRole],
        className,
      )}
      selectionColorClassName={Platform.OS === "android" ? "accent-focus/32" : undefined}
      {...props}
    />
  );
}

export type AppTextInputProps = Omit<RNTextInputProps, "placeholderTextColor"> & {
  readonly className?: string;
  readonly ref?: React.Ref<TextInputInstance>;
};

export function AppTextInput({ className, ref, ...props }: AppTextInputProps) {
  return (
    <RNTextInput
      ref={ref}
      className={cn(
        "min-h-13.5 rounded-sm border border-input-border bg-input px-3.5 py-3 font-sans text-base text-foreground",
        className,
      )}
      placeholderTextColorClassName="accent-placeholder"
      selectionColorClassName={"accent-focus/32"}
      cursorColorClassName={"accent-focus"}
      selectionHandleColorClassName={Platform.OS === "android" ? "accent-focus" : undefined}
      {...props}
    />
  );
}
