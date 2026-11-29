cmake_minimum_required(VERSION 3.22.1)
project(noli_terminal_jni CXX)

# The shared terminal core (modules/noli-terminal/cpp) on upstream
# libghostty-vt, vendored by scripts/libghostty-vt.ts (lock:
# modules/noli-terminal/libghostty-vt.lock.json).
set(TERMINAL_CORE_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../cpp")
set(LIBGHOSTTY_VT_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../vendor/libghostty-vt")
set(LIBGHOSTTY_VT_LIBRARY "${LIBGHOSTTY_VT_DIR}/android/jniLibs/${ANDROID_ABI}/libghostty-vt.so")
if(NOT EXISTS "${LIBGHOSTTY_VT_LIBRARY}")
  message(FATAL_ERROR "libghostty-vt has no ${ANDROID_ABI} library at ${LIBGHOSTTY_VT_LIBRARY} (bun scripts/libghostty-vt.ts check)")
endif()

add_library(ghostty-vt SHARED IMPORTED)
set_target_properties(ghostty-vt PROPERTIES IMPORTED_LOCATION "${LIBGHOSTTY_VT_LIBRARY}")

add_library(noli_terminal_jni SHARED noli_terminal_jni.cpp "${TERMINAL_CORE_DIR}/TerminalCore.cpp")
set_target_properties(noli_terminal_jni PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
target_include_directories(noli_terminal_jni PRIVATE "${TERMINAL_CORE_DIR}" "${LIBGHOSTTY_VT_DIR}/include")
target_compile_options(noli_terminal_jni PRIVATE -Wall -Wextra -Werror -fvisibility=hidden -fno-exceptions)
# 16 KiB pages (Android 15+), as every native library in the APK.
target_link_options(noli_terminal_jni PRIVATE "-Wl,-z,max-page-size=16384" "-Wl,--no-undefined")
target_link_libraries(noli_terminal_jni PRIVATE ghostty-vt)
