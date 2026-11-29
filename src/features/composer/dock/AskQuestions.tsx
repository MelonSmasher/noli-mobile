import type { AskAnswer, AskQuestion, InputAnswer } from "@melonsmasher/noli-contracts";
import {
  askActivityAnswers,
  askAnswers,
  askDraft,
  chooseAskOption,
  firstMissingAskQuestion,
  rememberAskDraft,
  writeAskCustom,
  type AskDraft,
} from "@melonsmasher/noli-presentation/timeline";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { RADII, SPACE, TOUCH_TARGET } from "../../../ui/metrics";
import { makeStyles, useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { ComposerButton } from "../controls";
import { ComposerIcon } from "../icons";
import { splitRecommended } from "./live-input";

export interface AskQuestionsProps {
  /** `askDraftKey(serverId, decisionKey)`: drafts survive the dock remounting. */
  readonly draftKey: string;
  readonly questions: readonly AskQuestion[];
  readonly disabled: boolean;
  readonly onAnswer: (answer: InputAnswer) => void;
  /** Whether anything is typed or chosen, for the discard confirmation. */
  readonly onDraft?: (draft: AskDraft) => void;
  /**
   * Each edit of a native form with an inactivity timeout, as the answers it
   * holds so far (`inputs.activity`); never a submission.
   */
  readonly onActivity?: (answers: AskAnswer[]) => void;
}

/**
 * Desktop `AskQuestions.svelte`: one card per question. A plain question
 * offers its options plus "Your own answer"; a native form field
 * (`AskQuestion.form`) shows its context and error, asks for text when it is
 * a text field, says whether it is required, and offers its own answer only
 * when the field allows one.
 */
export function AskQuestions({
  draftKey,
  questions,
  disabled,
  onAnswer,
  onDraft,
  onActivity,
}: AskQuestionsProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [draft, setDraft] = useState<AskDraft>(() => askDraft(draftKey, [...questions]));
  const answers = askAnswers([...questions], draft);
  const missing = firstMissingAskQuestion([...questions], draft);
  const update = (next: AskDraft) => {
    if (next === draft) return;
    setDraft(next);
    rememberAskDraft(draftKey, next);
    onDraft?.(next);
    if ((questions[0]?.form?.inactivity_timeout_ms ?? 0) > 0)
      onActivity?.(askActivityAnswers([...questions], next));
  };
  return (
    <View style={styles.ask}>
      {questions.map((question, index) => {
        const field = question.form ?? null;
        const entry = draft[question.id] ?? { selected: [], custom: "" };
        return (
          <View
            key={question.id}
            style={styles.card}
            accessibilityRole={question.multi || field?.text ? undefined : "radiogroup"}
          >
            <AppText variant="caption" tone="muted">
              {index + 1} / {questions.length}
              {question.header ? `  ${question.header}` : ""}
            </AppText>
            <AppText variant="footnote" weight="semibold">
              {question.question}
            </AppText>
            {field?.context ? (
              <AppText variant="caption" tone="text2">
                {field.context}
              </AppText>
            ) : null}
            {field?.error ? (
              <AppText variant="caption" tone="bad" accessibilityRole="alert">
                {field.error}
              </AppText>
            ) : null}
            {field?.text ? (
              <>
                <AppText variant="caption" tone="muted">
                  {`Your answer (${field.required ? "required" : "optional"})`}
                </AppText>
                <TextInput
                  value={entry.custom}
                  editable={!disabled}
                  multiline={field.text.multiline}
                  accessibilityLabel={`Your answer to question ${index + 1}`}
                  placeholder={field.text.placeholder}
                  placeholderTextColor={colors.muted}
                  onChangeText={(value) => update(writeAskCustom(draft, question, value))}
                  style={[styles.custom, { color: colors.text, borderColor: colors.border }]}
                />
              </>
            ) : (
              <>
                {question.multi ? (
                  <AppText variant="caption" tone="muted">
                    {field?.required ? "Pick at least one." : "Pick any."}
                    {entry.selected.length === 0 ? " None selected." : ""}
                  </AppText>
                ) : field ? (
                  <AppText variant="caption" tone="muted">
                    {field.required ? "One answer required." : "Optional."}
                  </AppText>
                ) : null}
                {question.options.map((option, optionIndex) => {
                  const label = splitRecommended(option.label);
                  const chosen = entry.selected.includes(option.label);
                  const recommended = question.recommended === optionIndex || label.recommended;
                  return (
                    <Touchable
                      key={optionIndex}
                      accessibilityRole={question.multi ? "checkbox" : "radio"}
                      accessibilityState={{ checked: chosen, disabled }}
                      accessibilityLabel={`${label.text}${recommended ? ", recommended" : ""}${option.description ? `, ${option.description}` : ""}`}
                      disabled={disabled}
                      onPress={() => update(chooseAskOption(draft, question, option.label))}
                      style={[
                        styles.option,
                        chosen && {
                          borderColor: colors.accent,
                          backgroundColor: colors.accentSoft,
                        },
                      ]}
                    >
                      <View style={styles.mark}>
                        {chosen ? (
                          <ComposerIcon name="check" color={colors.accentText} size={14} />
                        ) : null}
                      </View>
                      <View style={styles.optionText}>
                        <AppText variant="footnote">
                          {label.text}
                          {recommended ? (
                            <AppText variant="caption" tone="accent">
                              {"  Recommended"}
                            </AppText>
                          ) : null}
                        </AppText>
                        {option.description ? (
                          <AppText variant="caption" tone="text2">
                            {option.description}
                          </AppText>
                        ) : null}
                        {option.preview ? (
                          <AppText variant="caption" mono tone="text2">
                            {option.preview}
                          </AppText>
                        ) : null}
                      </View>
                    </Touchable>
                  );
                })}
                {field && !field.required && !question.multi && entry.selected[0] ? (
                  <ComposerButton
                    label="Clear selection"
                    accessibilityLabel={`Clear the selection for question ${index + 1}`}
                    disabled={disabled}
                    onPress={() => update(chooseAskOption(draft, question, entry.selected[0]!))}
                  />
                ) : null}
                {!field || field.custom ? (
                  <>
                    <AppText variant="caption" tone="muted">
                      Your own answer
                    </AppText>
                    <TextInput
                      value={entry.custom}
                      editable={!disabled}
                      multiline
                      accessibilityLabel={`Your own answer to question ${index + 1}`}
                      placeholder={
                        question.multi
                          ? "Add details or another choice…"
                          : "Write a different answer…"
                      }
                      placeholderTextColor={colors.muted}
                      onChangeText={(value) => update(writeAskCustom(draft, question, value))}
                      style={[styles.custom, { color: colors.text, borderColor: colors.border }]}
                    />
                  </>
                ) : null}
              </>
            )}
          </View>
        );
      })}
      <View style={styles.submit}>
        {missing >= 0 ? (
          <AppText variant="caption" tone="muted" style={styles.flex}>
            Answer question {missing + 1} to submit.
          </AppText>
        ) : !answers ? (
          <AppText variant="caption" tone="muted" style={styles.flex}>
            No questions to answer.
          </AppText>
        ) : (
          <View style={styles.flex} />
        )}
        <ComposerButton
          label="Submit answers"
          accessibilityLabel="Submit answers"
          tone="accent"
          disabled={disabled || !answers}
          onPress={() => {
            if (answers) onAnswer({ kind: "ask", answers });
          }}
          testID="composer.dock.ask.submit"
        />
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    ask: { gap: SPACE.sm },
    card: {
      gap: SPACE.xxs * 2,
      padding: SPACE.sm,
      borderRadius: RADII.input,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    option: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xs,
      minHeight: TOUCH_TARGET,
      paddingHorizontal: SPACE.xs,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
    },
    mark: { width: 14, alignItems: "center" },
    optionText: { flex: 1, minWidth: 0 },
    custom: {
      minHeight: TOUCH_TARGET,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: 8,
      paddingHorizontal: SPACE.xs,
      textAlignVertical: "top",
    },
    submit: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    flex: { flex: 1 },
  }),
);
