import { useNavigation, type StaticScreenProps } from "@react-navigation/native";

import { SheetScreen } from "../ui/Screen";
import { NotPairedState } from "./NotPairedState";
import type { ThreadParams } from "./ThreadScreen";

export { AgentsSheetScreen } from "../features/agents/AgentsSheet";
export { SessionSheetScreen } from "../features/metrics/SessionSheet";

/** Changes: the thread's working-tree diff and PR/MR state. */
export { ChangesScreen } from "../features/changes/ChangesScreen";
export { ChangesFilesScreen } from "../features/changes/ChangesFilesScreen";
export { CreateReviewScreen } from "../features/changes/CreateReviewScreen";

/** Terminal: the integrated remote terminal. */
export { TerminalScreen } from "../features/terminal/TerminalScreen";

export interface AttachmentParams extends ThreadParams {
  readonly attachment: string;
}

/** Full-screen viewer for images and files from the timeline. */
export function AttachmentViewerScreen({ route }: StaticScreenProps<AttachmentParams>) {
  const navigation = useNavigation();
  return (
    <SheetScreen
      title="Attachment"
      onClose={() => navigation.goBack()}
      centred
      presentation="fullScreen"
      testID="attachment.screen"
    >
      <NotPairedState
        machine={route.params.machine}
        subject="this attachment"
        testID="attachment.unavailable"
      />
    </SheetScreen>
  );
}
