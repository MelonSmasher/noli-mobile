/* global jest */
// react-native-keyboard-controller's native module does not exist under Jest;
// its own mock stands in.
jest.mock("react-native-keyboard-controller", () =>
  require("react-native-keyboard-controller/jest"),
);

// The pasteboard is native; suites that replace expo-modules-core cannot load it.
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async () => true) }));

// LegendList's keyboard-aware list reaches into the list's internals, which
// suites that mock "@legendapp/list/react-native" do not provide. Under Jest
// it is the plain LegendList (mocked or not); keyboard lift is native-only.
jest.mock("@legendapp/list/keyboard", () => {
  const { createElement, forwardRef } = require("react");
  return {
    KeyboardAwareLegendList: forwardRef(function KeyboardAwareLegendList(props, ref) {
      return createElement(require("@legendapp/list/react-native").LegendList, { ...props, ref });
    }),
  };
});

// Voice input's settings file is expo-file-system, which
// suites that replace expo-modules-core cannot load; under Jest voice keeps
// its settings in memory. Controller tests pass their own store.
jest.mock("./src/features/voice/native-io", () => ({
  voiceSettingsFile: { read: () => null, write: () => undefined },
}));
