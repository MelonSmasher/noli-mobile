cmake_minimum_required(VERSION 3.22.1)
project(noli_mesh_jni C)

# Set by android/build.gradle: the vendored Mesh Core package (noli_mesh.h) and
# the libnolimesh.so files extracted from its AAR, one directory per ABI.
if(NOT NOLI_MESH_INCLUDE_DIR OR NOT NOLI_MESH_JNI_DIR)
  message(FATAL_ERROR "NOLI_MESH_INCLUDE_DIR and NOLI_MESH_JNI_DIR must be set (run: node apps/mobile/modules/noli-mesh/scripts/mesh-core.mts fetch ios android)")
endif()

set(NOLI_MESH_LIBRARY "${NOLI_MESH_JNI_DIR}/${ANDROID_ABI}/libnolimesh.so")
if(NOT EXISTS "${NOLI_MESH_LIBRARY}")
  message(FATAL_ERROR "Mesh Core has no ${ANDROID_ABI} library at ${NOLI_MESH_LIBRARY}")
endif()

# libnolimesh.so carries no DT_SONAME; IMPORTED_NO_SONAME makes CMake link it
# as -lnolimesh so our DT_NEEDED names the file, not the build path.
add_library(nolimesh SHARED IMPORTED)
set_target_properties(nolimesh PROPERTIES
  IMPORTED_LOCATION "${NOLI_MESH_LIBRARY}"
  IMPORTED_NO_SONAME TRUE)

add_library(noli_mesh_jni SHARED noli_mesh_jni.c)
target_include_directories(noli_mesh_jni PRIVATE "${NOLI_MESH_INCLUDE_DIR}")
target_compile_options(noli_mesh_jni PRIVATE -std=c11 -Wall -Wextra -Werror -fvisibility=hidden)
# 16 KiB page alignment (Android 15+ devices with 16 KiB pages).
target_link_options(noli_mesh_jni PRIVATE "-Wl,-z,max-page-size=16384" "-Wl,--no-undefined")
target_link_libraries(noli_mesh_jni PRIVATE nolimesh)
