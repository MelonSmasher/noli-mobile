/*
 * JNI shim between codes.noli.mobile.mesh.NoliMeshNative and Mesh Core's C
 * ABI (noli_mesh.h, mobile_c_abi 1 and 2). Thin wrappers only: no protocol bytes.
 *
 * Strings cross as UTF-8 byte arrays (JNI's "modified UTF-8" cannot carry
 * supplementary characters or embedded NULs faithfully). Failures throw
 * codes.noli.mobile.mesh.NoliMeshException(code, err text).
 *
 * Key protector: noli_mesh_open copies the struct and keeps `context`, whose
 * callbacks call the Kotlin ProtectorBridge on the thread that called open,
 * reset or discard. The context holds a JNI global reference to the bridge
 * until noli_mesh_close for that handle returns.
 */
#include <jni.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "noli_mesh.h"

#define ERR_LEN 256

static JavaVM *g_vm;
static jclass g_exception_class;    /* NoliMeshException */
static jmethodID g_exception_init;  /* (ILjava/lang/String;)V */
static jclass g_status_class;       /* NativeStatus */
static jmethodID g_status_init;     /* (J[B)V */
static jmethodID g_bridge_wrap;     /* (Ljava/lang/String;[B[B)I */
static jmethodID g_bridge_unwrap;   /* (Ljava/lang/String;[B[B)I */
static jmethodID g_bridge_count;    /* (Ljava/lang/String;)J */
static jmethodID g_bridge_prune;    /* (Ljava/lang/String;)J */

typedef struct protector_context {
	jobject bridge; /* global reference */
	noli_mesh_handle handle;
	struct protector_context *next;
} protector_context;

/* Contexts of open handles, so close can release the bridge reference. */
static pthread_mutex_t g_contexts_lock = PTHREAD_MUTEX_INITIALIZER;
static protector_context *g_contexts;

static void throw_mesh(JNIEnv *env, int32_t code, const char *message) {
	if ((*env)->ExceptionCheck(env)) return;
	jstring text = (*env)->NewStringUTF(env, message);
	if (text == NULL) return; /* OutOfMemoryError pending */
	jobject error = (*env)->NewObject(env, g_exception_class, g_exception_init, (jint)code, text);
	if (error != NULL) (*env)->Throw(env, (jthrowable)error);
}

/* Copies a Java byte[] into a new NUL-terminated C string; NULL with an
 * exception pending when it cannot. */
static char *utf8_from_bytes(JNIEnv *env, jbyteArray bytes) {
	if (bytes == NULL) {
		throw_mesh(env, NOLI_MESH_E_INVALID_ARGUMENT, "missing string argument");
		return NULL;
	}
	jsize len = (*env)->GetArrayLength(env, bytes);
	char *out = malloc((size_t)len + 1);
	if (out == NULL) {
		throw_mesh(env, NOLI_MESH_E_INTERNAL, "out of memory");
		return NULL;
	}
	(*env)->GetByteArrayRegion(env, bytes, 0, len, (jbyte *)out);
	out[len] = '\0';
	if (memchr(out, '\0', (size_t)len) != NULL) {
		free(out);
		throw_mesh(env, NOLI_MESH_E_INVALID_ARGUMENT, "string argument contains NUL");
		return NULL;
	}
	return out;
}

static void zero_java_bytes(JNIEnv *env, jbyteArray array) {
	if (array == NULL) return;
	jsize len = (*env)->GetArrayLength(env, array);
	jbyte *zeros = calloc((size_t)len + 1, 1);
	if (zeros == NULL) return;
	(*env)->SetByteArrayRegion(env, array, 0, len, zeros);
	free(zeros);
}

/* The thread that called noli_mesh_open is a Java thread already attached to
 * the VM; callbacks never run anywhere else. */
static JNIEnv *callback_env(void) {
	JNIEnv *env = NULL;
	if ((*g_vm)->GetEnv(g_vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) return NULL;
	return env;
}

/* A Java exception escaping a callback is a host bug: clear it so the JNI
 * call can return, and report the keystore as unavailable. */
static int32_t callback_result(JNIEnv *env, jlong value) {
	if ((*env)->ExceptionCheck(env)) {
		(*env)->ExceptionClear(env);
		return NOLI_MESH_KEY_UNAVAILABLE;
	}
	if (value < 0) {
		jlong code = -value;
		if (code == NOLI_MESH_KEY_LOCKED || code == NOLI_MESH_KEY_MISSING) return (int32_t)code;
		return NOLI_MESH_KEY_UNAVAILABLE;
	}
	return NOLI_MESH_KEY_OK;
}

/* wrap/unwrap share one shape: bridge(generation, input, output) returns the
 * output length (>= 0) or -NOLI_MESH_KEY_*. */
static int32_t transform(void *context, jmethodID method, const char *generation, const uint8_t *in,
                         size_t in_len, uint8_t *out, size_t out_capacity, size_t *out_len) {
	protector_context *ctx = context;
	JNIEnv *env = callback_env();
	if (env == NULL || generation == NULL || in == NULL || out == NULL || out_len == NULL) {
		return NOLI_MESH_KEY_UNAVAILABLE;
	}
	if (in_len > (size_t)INT32_MAX || out_capacity > (size_t)INT32_MAX) return NOLI_MESH_KEY_UNAVAILABLE;
	if ((*env)->PushLocalFrame(env, 4) != JNI_OK) {
		(*env)->ExceptionClear(env);
		return NOLI_MESH_KEY_UNAVAILABLE;
	}
	int32_t result = NOLI_MESH_KEY_UNAVAILABLE;
	jstring gen = (*env)->NewStringUTF(env, generation);
	jbyteArray input = gen != NULL ? (*env)->NewByteArray(env, (jsize)in_len) : NULL;
	jbyteArray output = input != NULL ? (*env)->NewByteArray(env, (jsize)out_capacity) : NULL;
	if (output == NULL) {
		(*env)->ExceptionClear(env);
	} else {
		(*env)->SetByteArrayRegion(env, input, 0, (jsize)in_len, (const jbyte *)in);
		jint written = (*env)->CallIntMethod(env, ctx->bridge, method, gen, input, output);
		result = callback_result(env, written);
		if (result == NOLI_MESH_KEY_OK) {
			if ((size_t)written > out_capacity) {
				result = NOLI_MESH_KEY_UNAVAILABLE;
			} else {
				(*env)->GetByteArrayRegion(env, output, 0, written, (jbyte *)out);
				*out_len = (size_t)written;
			}
		}
		/* Neither data keys nor wrapped keys stay in the Java heap's arrays. */
		zero_java_bytes(env, input);
		zero_java_bytes(env, output);
	}
	(*env)->PopLocalFrame(env, NULL);
	return result;
}

static int32_t protector_wrap(void *context, const char *generation, const uint8_t *data_key, size_t data_key_len,
                              uint8_t *out, size_t out_capacity, size_t *out_len) {
	return transform(context, g_bridge_wrap, generation, data_key, data_key_len, out, out_capacity, out_len);
}

static int32_t protector_unwrap(void *context, const char *generation, const uint8_t *wrapped, size_t wrapped_len,
                                uint8_t *out, size_t out_capacity, size_t *out_len) {
	return transform(context, g_bridge_unwrap, generation, wrapped, wrapped_len, out, out_capacity, out_len);
}

/* count/prune: bridge(name) returns the number (>= 0) or -NOLI_MESH_KEY_*. */
static int32_t enumerate(void *context, jmethodID method, const char *name, uint32_t *out) {
	protector_context *ctx = context;
	JNIEnv *env = callback_env();
	if (env == NULL || name == NULL || out == NULL) return NOLI_MESH_KEY_UNAVAILABLE;
	jstring arg = (*env)->NewStringUTF(env, name);
	if (arg == NULL) {
		(*env)->ExceptionClear(env);
		return NOLI_MESH_KEY_UNAVAILABLE;
	}
	jlong value = (*env)->CallLongMethod(env, ctx->bridge, method, arg);
	(*env)->DeleteLocalRef(env, arg);
	int32_t result = callback_result(env, value);
	if (result == NOLI_MESH_KEY_OK) {
		if (value > (jlong)UINT32_MAX) return NOLI_MESH_KEY_UNAVAILABLE;
		*out = (uint32_t)value;
	}
	return result;
}

static int32_t protector_count(void *context, const char *except, uint32_t *out_count) {
	return enumerate(context, g_bridge_count, except, out_count);
}

static int32_t protector_prune(void *context, const char *keep, uint32_t *out_removed) {
	return enumerate(context, g_bridge_prune, keep, out_removed);
}

static jclass global_class(JNIEnv *env, const char *name) {
	jclass local = (*env)->FindClass(env, name);
	if (local == NULL) return NULL;
	jclass global = (*env)->NewGlobalRef(env, local);
	(*env)->DeleteLocalRef(env, local);
	return global;
}

JNIEXPORT jint JNI_OnLoad(JavaVM *vm, void *reserved) {
	(void)reserved;
	JNIEnv *env = NULL;
	if ((*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;
	g_vm = vm;
	/* Resolved here, where FindClass sees the app's class loader. */
	g_exception_class = global_class(env, "codes/noli/mobile/mesh/NoliMeshException");
	g_status_class = global_class(env, "codes/noli/mobile/mesh/NativeStatus");
	jclass bridge = (*env)->FindClass(env, "codes/noli/mobile/mesh/ProtectorBridge");
	if (g_exception_class == NULL || g_status_class == NULL || bridge == NULL) return JNI_ERR;
	g_exception_init = (*env)->GetMethodID(env, g_exception_class, "<init>", "(ILjava/lang/String;)V");
	g_status_init = (*env)->GetMethodID(env, g_status_class, "<init>", "(J[B)V");
	g_bridge_wrap = (*env)->GetMethodID(env, bridge, "wrap", "(Ljava/lang/String;[B[B)I");
	g_bridge_unwrap = (*env)->GetMethodID(env, bridge, "unwrap", "(Ljava/lang/String;[B[B)I");
	g_bridge_count = (*env)->GetMethodID(env, bridge, "count", "(Ljava/lang/String;)J");
	g_bridge_prune = (*env)->GetMethodID(env, bridge, "prune", "(Ljava/lang/String;)J");
	(*env)->DeleteLocalRef(env, bridge);
	if (g_exception_init == NULL || g_status_init == NULL || g_bridge_wrap == NULL || g_bridge_unwrap == NULL ||
	    g_bridge_count == NULL || g_bridge_prune == NULL) {
		return JNI_ERR;
	}
	return JNI_VERSION_1_6;
}

JNIEXPORT jint JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_abiVersion(JNIEnv *env, jclass cls) {
	(void)env;
	(void)cls;
	return (jint)noli_mesh_abi_version();
}

JNIEXPORT jlong JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_open(JNIEnv *env, jclass cls, jbyteArray state_dir,
                                                                          jbyteArray name, jobject bridge) {
	(void)cls;
	if (bridge == NULL) {
		throw_mesh(env, NOLI_MESH_E_INVALID_ARGUMENT, "missing key protector");
		return 0;
	}
	char *dir = utf8_from_bytes(env, state_dir);
	if (dir == NULL) return 0;
	char *display = utf8_from_bytes(env, name);
	if (display == NULL) {
		free(dir);
		return 0;
	}
	protector_context *ctx = calloc(1, sizeof(*ctx));
	if (ctx == NULL || (ctx->bridge = (*env)->NewGlobalRef(env, bridge)) == NULL) {
		free(ctx);
		free(dir);
		free(display);
		throw_mesh(env, NOLI_MESH_E_INTERNAL, "out of memory");
		return 0;
	}
	noli_mesh_key_protector protector = {
		.context = ctx,
		.wrap = protector_wrap,
		.unwrap = protector_unwrap,
		.count = protector_count,
		.prune = protector_prune,
	};
	char err[ERR_LEN] = {0};
	noli_mesh_handle handle = 0;
	int32_t rc = noli_mesh_open(dir, display, &protector, &handle, err, sizeof(err));
	free(dir);
	free(display);
	if (rc != NOLI_MESH_OK) {
		(*env)->DeleteGlobalRef(env, ctx->bridge);
		free(ctx);
		throw_mesh(env, rc, err);
		return 0;
	}
	ctx->handle = handle;
	pthread_mutex_lock(&g_contexts_lock);
	ctx->next = g_contexts;
	g_contexts = ctx;
	pthread_mutex_unlock(&g_contexts_lock);
	return (jlong)handle;
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_close(JNIEnv *env, jclass cls, jlong handle) {
	(void)cls;
	char err[ERR_LEN] = {0};
	int32_t rc = noli_mesh_close((noli_mesh_handle)handle, err, sizeof(err));
	/* Callbacks never run after noli_mesh_close returns, whatever it returned
	 * (a second close fails with NOLI_MESH_E_HANDLE), so the bridge goes. */
	pthread_mutex_lock(&g_contexts_lock);
	protector_context **link = &g_contexts;
	protector_context *found = NULL;
	while (*link != NULL) {
		if ((*link)->handle == (noli_mesh_handle)handle) {
			found = *link;
			*link = found->next;
			break;
		}
		link = &(*link)->next;
	}
	pthread_mutex_unlock(&g_contexts_lock);
	if (found != NULL) {
		(*env)->DeleteGlobalRef(env, found->bridge);
		free(found);
	}
	if (rc != NOLI_MESH_OK) throw_mesh(env, rc, err);
}

/* The mobile_c_abi of the noli_mesh.h this shim was compiled against; the
 * linked library must report the same. */
JNIEXPORT jint JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_headerAbiVersion(JNIEnv *env, jclass cls) {
	(void)env;
	(void)cls;
	return (jint)NOLI_MESH_ABI_VERSION;
}

/* noli_mesh_dial_forwarded exists from mobile_c_abi 2. Against an older
 * header the shim says so and every forwarded dial is refused, so no
 * listener can forward. */
JNIEXPORT jboolean JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_forwardedDialAvailable(JNIEnv *env,
                                                                                            jclass cls) {
	(void)env;
	(void)cls;
#if NOLI_MESH_ABI_VERSION >= 2
	return JNI_TRUE;
#else
	return JNI_FALSE;
#endif
}

#define SIMPLE_CALL(java_name, c_call)                                                                   \
	JNIEXPORT void JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_##java_name(JNIEnv *env, jclass cls, \
	                                                                                 jlong handle) {        \
		(void)cls;                                                                                   \
		char err[ERR_LEN] = {0};                                                                     \
		int32_t rc = c_call((noli_mesh_handle)handle, err, sizeof(err));                             \
		if (rc != NOLI_MESH_OK) throw_mesh(env, rc, err);                                            \
	}

SIMPLE_CALL(enable, noli_mesh_enable)
SIMPLE_CALL(login, noli_mesh_login)
SIMPLE_CALL(disconnect, noli_mesh_disconnect)
SIMPLE_CALL(resume, noli_mesh_resume)
SIMPLE_CALL(discover, noli_mesh_discover)
/* Reset calls the open handle's protector on this (the worker) thread. */
SIMPLE_CALL(reset, noli_mesh_reset)
SIMPLE_CALL(acknowledgeStateReset, noli_mesh_acknowledge_state_reset)

/* Calls that name one string id: a pairing transaction's request id, or a
 * paired server's instance id (forget). */
#define REQUEST_CALL(java_name, c_call)                                                                  \
	JNIEXPORT void JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_##java_name(                       \
	    JNIEnv *env, jclass cls, jlong handle, jbyteArray request_id) {                                      \
		(void)cls;                                                                                   \
		char *id = utf8_from_bytes(env, request_id);                                                 \
		if (id == NULL) return;                                                                      \
		char err[ERR_LEN] = {0};                                                                     \
		int32_t rc = c_call((noli_mesh_handle)handle, id, err, sizeof(err));                         \
		free(id);                                                                                    \
		if (rc != NOLI_MESH_OK) throw_mesh(env, rc, err);                                            \
	}

REQUEST_CALL(pairConfirm, noli_mesh_pair_confirm)
REQUEST_CALL(pairCancel, noli_mesh_pair_cancel)
REQUEST_CALL(forget, noli_mesh_forget)

JNIEXPORT void JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_discardProtectedState(JNIEnv *env, jclass cls,
                                                                                          jbyteArray state_dir,
                                                                                          jobject bridge) {
	(void)cls;
	if (bridge == NULL) {
		throw_mesh(env, NOLI_MESH_E_INVALID_ARGUMENT, "missing key protector");
		return;
	}
	char *dir = utf8_from_bytes(env, state_dir);
	if (dir == NULL) return;
	/* The callbacks run only during this call, on this thread, so the local
	 * reference to the bridge stays valid for all of them. */
	protector_context ctx = {.bridge = bridge, .handle = 0, .next = NULL};
	noli_mesh_key_protector protector = {
		.context = &ctx,
		.wrap = protector_wrap,
		.unwrap = protector_unwrap,
		.count = protector_count,
		.prune = protector_prune,
	};
	char err[ERR_LEN] = {0};
	int32_t rc = noli_mesh_discard_protected_state(dir, &protector, err, sizeof(err));
	free(dir);
	if (rc != NOLI_MESH_OK) throw_mesh(env, rc, err);
}

/* Copies a library-owned JSON string into a new byte[] and releases it
 * (also on failure); NULL with an exception pending when it cannot. */
static jbyteArray json_bytes(JNIEnv *env, char *json, const char *missing) {
	if (json == NULL) {
		throw_mesh(env, NOLI_MESH_E_INTERNAL, missing);
		return NULL;
	}
	size_t len = strlen(json);
	jbyteArray bytes = len <= (size_t)INT32_MAX ? (*env)->NewByteArray(env, (jsize)len) : NULL;
	if (bytes != NULL) (*env)->SetByteArrayRegion(env, bytes, 0, (jsize)len, (const jbyte *)json);
	noli_mesh_string_free(json);
	if (bytes == NULL) throw_mesh(env, NOLI_MESH_E_INTERNAL, "JSON too large");
	return bytes;
}

JNIEXPORT jbyteArray JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_pairStart(JNIEnv *env, jclass cls,
                                                                                    jlong handle, jbyteArray peer_id) {
	(void)cls;
	char *peer = utf8_from_bytes(env, peer_id);
	if (peer == NULL) return NULL;
	char err[ERR_LEN] = {0};
	char *json = NULL;
	int32_t rc = noli_mesh_pair_start((noli_mesh_handle)handle, peer, &json, err, sizeof(err));
	free(peer);
	if (rc != NOLI_MESH_OK) {
		noli_mesh_string_free(json);
		throw_mesh(env, rc, err);
		return NULL;
	}
	return json_bytes(env, json, "pairing without JSON");
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_suspend(JNIEnv *env, jclass cls, jlong handle,
                                                                            jint timeout_ms) {
	(void)cls;
	char err[ERR_LEN] = {0};
	int32_t rc = noli_mesh_suspend((noli_mesh_handle)handle, (uint32_t)timeout_ms, err, sizeof(err));
	if (rc != NOLI_MESH_OK) throw_mesh(env, rc, err);
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_setNetwork(JNIEnv *env, jclass cls, jlong handle,
                                                                               jbyteArray network_json) {
	(void)cls;
	char *json = utf8_from_bytes(env, network_json);
	if (json == NULL) return;
	char err[ERR_LEN] = {0};
	int32_t rc = noli_mesh_set_network((noli_mesh_handle)handle, json, err, sizeof(err));
	free(json);
	if (rc != NOLI_MESH_OK) throw_mesh(env, rc, err);
}

JNIEXPORT jbyteArray JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_status(JNIEnv *env, jclass cls,
                                                                                 jlong handle) {
	(void)cls;
	char err[ERR_LEN] = {0};
	char *json = NULL;
	int32_t rc = noli_mesh_status((noli_mesh_handle)handle, &json, err, sizeof(err));
	if (rc != NOLI_MESH_OK) {
		noli_mesh_string_free(json);
		throw_mesh(env, rc, err);
		return NULL;
	}
	return json_bytes(env, json, "status without JSON");
}

JNIEXPORT jobject JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_statusWait(JNIEnv *env, jclass cls,
                                                                                  jlong handle, jlong after_seq,
                                                                                  jint timeout_ms) {
	(void)cls;
	char err[ERR_LEN] = {0};
	uint64_t seq = 0;
	char *json = NULL;
	int32_t rc = noli_mesh_status_wait((noli_mesh_handle)handle, (uint64_t)after_seq, (uint32_t)timeout_ms, &seq,
	                                   &json, err, sizeof(err));
	if (rc != NOLI_MESH_OK) {
		noli_mesh_string_free(json);
		throw_mesh(env, rc, err);
		return NULL;
	}
	jbyteArray bytes = json_bytes(env, json, "status without JSON");
	if (bytes == NULL) return NULL;
	return (*env)->NewObject(env, g_status_class, g_status_init, (jlong)seq, bytes);
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_waitReady(JNIEnv *env, jclass cls, jlong handle,
                                                                          jbyteArray instance_id, jint timeout_ms) {
	(void)cls;
	char *id = utf8_from_bytes(env, instance_id);
	if (id == NULL) return;
	char err[ERR_LEN] = {0};
	int32_t rc = noli_mesh_wait_ready((noli_mesh_handle)handle, id, (uint32_t)timeout_ms, err, sizeof(err));
	free(id);
	if (rc != NOLI_MESH_OK) throw_mesh(env, rc, err);
}

/* Both dials return an owned descriptor (one end of an AF_UNIX socketpair)
 * that the caller closes exactly once; -1 with an exception pending on
 * failure. A descriptor the library wrote despite failing is closed here. */
typedef int32_t (*dial_fn)(noli_mesh_handle, const char *, int32_t *, char *, size_t);

static jint dial_with(JNIEnv *env, jlong handle, jbyteArray instance_id, dial_fn dial) {
	char *id = utf8_from_bytes(env, instance_id);
	if (id == NULL) return -1;
	char err[ERR_LEN] = {0};
	int32_t fd = -1;
	int32_t rc = dial((noli_mesh_handle)handle, id, &fd, err, sizeof(err));
	free(id);
	if (rc != NOLI_MESH_OK) {
		if (fd >= 0) close(fd);
		throw_mesh(env, rc, err);
		return -1;
	}
	if (fd < 0) {
		throw_mesh(env, NOLI_MESH_E_INTERNAL, "the dial succeeded without a descriptor");
		return -1;
	}
	return (jint)fd;
}

/* An unforwarded stream: it carries this phone's identity, so only
 * exchange() uses it. */
JNIEXPORT jint JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_dial(JNIEnv *env, jclass cls, jlong handle,
                                                                     jbyteArray instance_id) {
	(void)cls;
	return dial_with(env, handle, instance_id, noli_mesh_dial);
}

/* A forwarded stream: the machine grants nothing on this phone's identity
 * alone over it. The only dial a loopback listener uses. */
JNIEXPORT jint JNICALL Java_codes_noli_mobile_mesh_NoliMeshNative_dialForwarded(JNIEnv *env, jclass cls,
                                                                              jlong handle, jbyteArray instance_id) {
	(void)cls;
#if NOLI_MESH_ABI_VERSION >= 2
	return dial_with(env, handle, instance_id, noli_mesh_dial_forwarded);
#else
	(void)handle;
	(void)instance_id;
	throw_mesh(env, NOLI_MESH_E_UNSUPPORTED, "The linked Mesh Core has no forwarded dial.");
	return -1;
#endif
}
