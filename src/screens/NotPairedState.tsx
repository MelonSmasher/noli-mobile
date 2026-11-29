import { StackActions, useNavigation } from "@react-navigation/native";

import { EmptyState } from "../ui/EmptyState";

export interface NotPairedStateProps {
  readonly machine: string;
  /** What the route would show, e.g. "this thread", "its changes". */
  readonly subject: string;
  readonly testID: string;
}

/**
 * The real state of every machine-scoped route until a machine is paired
 * (pairing is src/features/onboarding, the connection supervisor the Noli
 * client): the phone holds no
 * pairing for the machine in the link, so nothing is read and nothing is
 * faked.
 */
export function NotPairedState({ machine, subject, testID }: NotPairedStateProps) {
  const navigation = useNavigation();
  return (
    <EmptyState
      title={`Not paired with ${machine}`}
      detail={`This phone isn't paired with ${machine}, so ${subject} can't load. Pair it from Settings → Machines & Noli Mesh.`}
      action={{
        label: "Return home",
        onPress: () => navigation.dispatch(StackActions.popTo("Home")),
        testID: `${testID}.home`,
      }}
      testID={testID}
    />
  );
}
