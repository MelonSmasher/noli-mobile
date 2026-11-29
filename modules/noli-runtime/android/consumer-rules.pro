# libnoli_runtime_jni.so binds these by name (JNI symbols, FindClass,
# GetMethodID); renaming or removing them breaks the shim.
-keepclasseswithmembernames,includedescriptorclasses class codes.noli.mobile.runtime.NoliMeshNative {
    native <methods>;
}
-keep class codes.noli.mobile.runtime.NoliMeshException {
    <init>(int, java.lang.String);
}
-keep class codes.noli.mobile.runtime.NativeStatus {
    <init>(long, byte[]);
}
-keep class codes.noli.mobile.runtime.ProtectorBridge {
    int wrap(java.lang.String, byte[], byte[]);
    int unwrap(java.lang.String, byte[], byte[]);
    long count(java.lang.String);
    long prune(java.lang.String);
}

# noli-client-mobile's generated binding goes through JNA, which binds its
# Library objects, Structures (by field name) and Callbacks reflectively.
-keep class codes.noli.mobile.client.** { *; }
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }
-dontwarn java.awt.**
