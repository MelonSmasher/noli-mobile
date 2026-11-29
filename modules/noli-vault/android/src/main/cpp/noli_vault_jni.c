#include <jni.h>
#include <stdlib.h>
#include <string.h>

#include "noli_vault_sqlite.h"

/* JNI shim for codes.noli.mobile.vault.VaultNative. Paths and SQL cross as
 * NUL-terminated UTF-8 byte arrays; the key crosses only Kotlin -> C, into a
 * stack buffer that is wiped before returning. */

#define EXPORT __attribute__((visibility("default")))

static char *copy_cstring(JNIEnv *env, jbyteArray bytes) {
    if (!bytes) return NULL;
    jsize length = (*env)->GetArrayLength(env, bytes);
    if (length <= 0) return NULL;
    char *out = malloc((size_t)length);
    if (!out) return NULL;
    (*env)->GetByteArrayRegion(env, bytes, 0, length, (jbyte *)out);
    if (out[length - 1] != '\0') {
        free(out);
        return NULL;
    }
    return out;
}

static void wipe(void *buffer, size_t length) {
    volatile unsigned char *bytes = buffer;
    while (length--) *bytes++ = 0;
}

EXPORT JNIEXPORT jint JNICALL Java_codes_noli_mobile_vault_VaultNative_install(JNIEnv *env, jclass type) {
    (void)env;
    (void)type;
    return noli_vault_install();
}

EXPORT JNIEXPORT jint JNICALL Java_codes_noli_mobile_vault_VaultNative_setTarget(JNIEnv *env, jclass type,
                                                                                  jbyteArray path) {
    (void)type;
    char *value = copy_cstring(env, path);
    if (!value) return NOLI_VAULT_ERROR;
    int result = noli_vault_set_target(value);
    free(value);
    return result;
}

EXPORT JNIEXPORT jint JNICALL Java_codes_noli_mobile_vault_VaultNative_setKey(JNIEnv *env, jclass type,
                                                                               jbyteArray key) {
    (void)type;
    if (!key || (*env)->GetArrayLength(env, key) != NOLI_VAULT_DB_KEY_LEN) return NOLI_VAULT_ERROR;
    uint8_t buffer[NOLI_VAULT_DB_KEY_LEN];
    (*env)->GetByteArrayRegion(env, key, 0, NOLI_VAULT_DB_KEY_LEN, (jbyte *)buffer);
    int result = noli_vault_set_key(buffer, sizeof buffer);
    wipe(buffer, sizeof buffer);
    return result;
}

EXPORT JNIEXPORT void JNICALL Java_codes_noli_mobile_vault_VaultNative_clearKey(JNIEnv *env, jclass type,
                                                                                 jint reason) {
    (void)env;
    (void)type;
    noli_vault_clear_key(reason);
}

EXPORT JNIEXPORT jint JNICALL Java_codes_noli_mobile_vault_VaultNative_probe(JNIEnv *env, jclass type) {
    (void)env;
    (void)type;
    char message[256];
    return noli_vault_probe(message, sizeof message);
}

EXPORT JNIEXPORT jint JNICALL Java_codes_noli_mobile_vault_VaultNative_testExec(JNIEnv *env, jclass type,
                                                                                 jbyteArray path, jbyteArray sql) {
    (void)type;
    char *file = copy_cstring(env, path);
    char *statements = copy_cstring(env, sql);
    char message[256];
    int result = file && statements ? noli_vault_test_exec(file, statements, message, sizeof message) : -1;
    free(file);
    free(statements);
    return result;
}

EXPORT JNIEXPORT jint JNICALL Java_codes_noli_mobile_vault_VaultNative_testSchemaReadable(JNIEnv *env, jclass type,
                                                                                           jbyteArray path) {
    (void)type;
    char *file = copy_cstring(env, path);
    int result = file ? noli_vault_test_schema_readable(file) : -1;
    free(file);
    return result;
}
