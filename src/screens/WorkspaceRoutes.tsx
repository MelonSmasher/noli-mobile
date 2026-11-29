import { StackActions, useNavigation } from "@react-navigation/native";

import { EmptyState } from "../ui/EmptyState";
import { Screen } from "../ui/Screen";

export { TasksScreen } from "../features/tasks/screens/TasksScreen";

export {
  NewThreadDraftScreen,
  type NewThreadDraftParams,
} from "../features/new-thread/NewThreadDraftScreen";
export { NewThreadMachineScreen } from "../features/new-thread/NewThreadMachineScreen";
export {
  NewThreadProjectScreen,
  type NewThreadProjectParams,
} from "../features/new-thread/NewThreadProjectScreen";

/** Not-found: an unknown or refused deep link (navigation/deep-links.ts). */
export function NotFoundScreen() {
  const navigation = useNavigation();
  return (
    <Screen centred testID="notFound.screen">
      <EmptyState
        title="Link not opened"
        detail="Noli doesn't open this link: it isn't one Noli makes, or it's malformed. Nothing was opened or changed."
        action={{
          label: "Return home",
          onPress: () => navigation.dispatch(StackActions.popTo("Home")),
          testID: "notFound.home",
        }}
      />
    </Screen>
  );
}
