# libnoli_mesh_jni.so binds these by name (JNI symbols, FindClass,
# GetMethodID); renaming or removing them breaks the shim.
-keepclasseswithmembernames,includedescriptorclasses class codes.noli.mobile.mesh.NoliMeshNative {
    native <methods>;
}
-keep class codes.noli.mobile.mesh.NoliMeshException {
    <init>(int, java.lang.String);
}
-keep class codes.noli.mobile.mesh.NativeStatus {
    <init>(long, byte[]);
}
-keep class codes.noli.mobile.mesh.ProtectorBridge {
    int wrap(java.lang.String, byte[], byte[]);
    int unwrap(java.lang.String, byte[], byte[]);
    long count(java.lang.String);
    long prune(java.lang.String);
}
