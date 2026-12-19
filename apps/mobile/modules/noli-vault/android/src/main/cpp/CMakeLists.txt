cmake_minimum_required(VERSION 3.22.1)
project(noli_vault_jni C)

# The keying extension shared with iOS (../../../../common) and its JNI shim.
# It binds expo-sqlite's SQLCipher (libexpo-sqlite.so, exsqlite3_*) with
# dlopen/dlsym at run time, so nothing links against expo-sqlite here.
set(NOLI_VAULT_COMMON "${CMAKE_CURRENT_SOURCE_DIR}/../../../../common")

add_library(noli_vault_jni SHARED noli_vault_jni.c "${NOLI_VAULT_COMMON}/noli_vault_sqlite.c")
target_include_directories(noli_vault_jni PRIVATE "${NOLI_VAULT_COMMON}")
target_compile_options(noli_vault_jni PRIVATE -std=gnu11 -Wall -Wextra -Werror -fvisibility=hidden)
# 16 KiB page alignment (Android 15+ devices with 16 KiB pages).
target_link_options(noli_vault_jni PRIVATE "-Wl,-z,max-page-size=16384" "-Wl,--no-undefined")
target_link_libraries(noli_vault_jni PRIVATE dl)
