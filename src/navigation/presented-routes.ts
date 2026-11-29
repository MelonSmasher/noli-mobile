/**
 * Root routes presented over the stack rather than pushed onto it: iOS shows
 * them as form sheets or full-screen modals, Android as cards with their own
 * header (navigation/options). nav-map.test checks this against the iOS
 * presentations in the navigator.
 */
export const PRESENTED_ROUTES: Readonly<Record<string, true>> = {
  SessionSheet: true,
  Agents: true,
  ChangesFiles: true,
  CreateReview: true,
  AttachmentViewer: true,
  NewThread: true,
  Settings: true,
  RadioPlayer: true,
  Onboarding: true,
  Pair: true,
  Share: true,
};
