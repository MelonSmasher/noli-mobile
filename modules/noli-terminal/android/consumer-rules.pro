# libnoli_terminal_jni.so binds TerminalNative's natives by name.
-keepclasseswithmembernames,includedescriptorclasses class codes.noli.mobile.terminal.TerminalNative {
    native <methods>;
}
