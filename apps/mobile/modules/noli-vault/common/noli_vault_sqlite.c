#include "noli_vault_sqlite.h"

#include <limits.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef __ANDROID__
#include <dlfcn.h>
#endif

/* The few SQLite declarations used here, against expo-sqlite's prefixed
 * build. Its header is not included: it declares the codec API only when
 * compiled with SQLITE_HAS_CODEC. */
typedef struct sqlite3 sqlite3;
typedef struct sqlite3_stmt sqlite3_stmt;

#define SQLITE_OK 0
#define SQLITE_ERROR 1
#define SQLITE_AUTH 23
#define SQLITE_NOTADB 26
#define SQLITE_ROW 100
#define SQLITE_OPEN_READWRITE 0x00000002
#define SQLITE_OPEN_CREATE 0x00000004
#define SQLITE_OPEN_FULLMUTEX 0x00010000

typedef int (*open_v2_fn)(const char *, sqlite3 **, int, const char *);
typedef int (*close_v2_fn)(sqlite3 *);
typedef int (*prepare_v2_fn)(sqlite3 *, const char *, int, sqlite3_stmt **, const char **);
typedef int (*step_fn)(sqlite3_stmt *);
typedef const unsigned char *(*column_text_fn)(sqlite3_stmt *, int);
typedef int (*finalize_fn)(sqlite3_stmt *);
typedef int (*errcode_fn)(sqlite3 *);
typedef const char *(*errmsg_fn)(sqlite3 *);
typedef const char *(*db_filename_fn)(sqlite3 *, const char *);
typedef int (*key_v2_fn)(sqlite3 *, const char *, const void *, int);
typedef int (*auto_extension_fn)(void (*)(void));
typedef char *(*mprintf_fn)(const char *, ...);

static struct {
    open_v2_fn open_v2;
    close_v2_fn close_v2;
    prepare_v2_fn prepare_v2;
    step_fn step;
    column_text_fn column_text;
    finalize_fn finalize;
    errcode_fn errcode;
    errmsg_fn errmsg;
    db_filename_fn db_filename;
    key_v2_fn key_v2;
    auto_extension_fn auto_extension;
    mprintf_fn mprintf;
} api;

#ifndef __ANDROID__
/* iOS: expo-sqlite's static framework is linked into the same image. A build
 * without SQLCipher has no exsqlite3_key_v2 and fails to link, which is the
 * intended outcome: a cache that cannot be keyed is never built. */
extern int exsqlite3_open_v2(const char *, sqlite3 **, int, const char *);
extern int exsqlite3_close_v2(sqlite3 *);
extern int exsqlite3_prepare_v2(sqlite3 *, const char *, int, sqlite3_stmt **, const char **);
extern int exsqlite3_step(sqlite3_stmt *);
extern const unsigned char *exsqlite3_column_text(sqlite3_stmt *, int);
extern int exsqlite3_finalize(sqlite3_stmt *);
extern int exsqlite3_extended_errcode(sqlite3 *);
extern const char *exsqlite3_errmsg(sqlite3 *);
extern const char *exsqlite3_db_filename(sqlite3 *, const char *);
extern int exsqlite3_key_v2(sqlite3 *, const char *, const void *, int);
extern int exsqlite3_auto_extension(void (*)(void));
extern char *exsqlite3_mprintf(const char *, ...);
#endif

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static int installed;
static char target[PATH_MAX];
/* "x'<64 hex>'": SQLCipher's raw-key form, which skips its passphrase KDF. */
static char key_literal[2 * NOLI_VAULT_DB_KEY_LEN + 4];
static int key_held;
static int refusal = NOLI_VAULT_LOCKED;

static void wipe(void *buffer, size_t length) {
    volatile unsigned char *bytes = buffer;
    while (length--) *bytes++ = 0;
}

static void set_error(char *err, size_t err_len, const char *message) {
    if (err && err_len) snprintf(err, err_len, "%s", message ? message : "");
}

/* `path` with its directory resolved (the file itself may not exist yet). */
static int canonical(const char *path, char out[PATH_MAX]) {
    const char *slash = strrchr(path, '/');
    if (!slash || slash[1] == '\0') return 0;
    size_t dir_len = (size_t)(slash - path);
    char dir[PATH_MAX];
    if (dir_len == 0 || dir_len >= sizeof dir) return 0;
    memcpy(dir, path, dir_len);
    dir[dir_len] = '\0';
    char resolved[PATH_MAX];
    if (!realpath(dir, resolved)) return 0;
    int written = snprintf(out, PATH_MAX, "%s/%s", resolved, slash + 1);
    return written > 0 && written < PATH_MAX;
}

/* The automatic extension: SQLite calls it inside every open, as
 * xInit(db, pzErrMsg, pApi); a non-zero result fails that open. */
static int keying_extension(sqlite3 *db, char **message, const void *routines) {
    (void)routines;
    const char *file = api.db_filename(db, "main");
    if (!file || file[0] == '\0') return SQLITE_OK;
    char path[PATH_MAX];
    if (!canonical(file, path)) return SQLITE_OK;

    char literal[sizeof key_literal];
    int held;
    int reason;
    pthread_mutex_lock(&lock);
    int match = target[0] != '\0' && strcmp(path, target) == 0;
    held = key_held;
    reason = refusal;
    if (match && held) memcpy(literal, key_literal, sizeof literal);
    pthread_mutex_unlock(&lock);

    if (!match) return SQLITE_OK;
    if (!held) {
        if (message) {
            *message = api.mprintf(reason == NOLI_VAULT_LOCKED ? "noli-vault: the cache key is locked"
                                                               : "noli-vault: the cache key is unavailable");
        }
        return SQLITE_AUTH;
    }
    int rc = api.key_v2(db, "main", literal, (int)strlen(literal));
    wipe(literal, sizeof literal);
    if (rc != SQLITE_OK && message) *message = api.mprintf("noli-vault: keying failed (%d)", rc);
    return rc;
}

static int bind_api(void) {
#ifdef __ANDROID__
    void *library = dlopen("libexpo-sqlite.so", RTLD_NOW | RTLD_NOLOAD);
    if (!library) library = dlopen("libexpo-sqlite.so", RTLD_NOW);
    if (!library) return 0;
#define BIND(field, symbol) api.field = (__typeof__(api.field))dlsym(library, #symbol)
#else
#define BIND(field, symbol) api.field = symbol
#endif
    BIND(open_v2, exsqlite3_open_v2);
    BIND(close_v2, exsqlite3_close_v2);
    BIND(prepare_v2, exsqlite3_prepare_v2);
    BIND(step, exsqlite3_step);
    BIND(column_text, exsqlite3_column_text);
    BIND(finalize, exsqlite3_finalize);
    BIND(errcode, exsqlite3_extended_errcode);
    BIND(errmsg, exsqlite3_errmsg);
    BIND(db_filename, exsqlite3_db_filename);
    BIND(key_v2, exsqlite3_key_v2);
    BIND(auto_extension, exsqlite3_auto_extension);
    BIND(mprintf, exsqlite3_mprintf);
#undef BIND
    return api.open_v2 && api.close_v2 && api.prepare_v2 && api.step && api.column_text && api.finalize &&
           api.errcode && api.errmsg && api.db_filename && api.key_v2 && api.auto_extension && api.mprintf;
}

int noli_vault_install(void) {
    pthread_mutex_lock(&lock);
    int result = NOLI_VAULT_OK;
    if (!installed) {
        if (!bind_api()) {
            result = NOLI_VAULT_UNAVAILABLE;
        } else if (api.auto_extension((void (*)(void))keying_extension) != SQLITE_OK) {
            result = NOLI_VAULT_UNAVAILABLE;
        } else {
            installed = 1;
        }
    }
    pthread_mutex_unlock(&lock);
    return result;
}

int noli_vault_set_target(const char *path) {
    char resolved[PATH_MAX];
    if (!path || path[0] != '/' || !canonical(path, resolved)) return NOLI_VAULT_ERROR;
    pthread_mutex_lock(&lock);
    memcpy(target, resolved, sizeof target);
    pthread_mutex_unlock(&lock);
    return NOLI_VAULT_OK;
}

int noli_vault_set_key(const uint8_t *key, size_t len) {
    static const char hex[] = "0123456789abcdef";
    if (!key || len != NOLI_VAULT_DB_KEY_LEN) return NOLI_VAULT_ERROR;
    pthread_mutex_lock(&lock);
    char *out = key_literal;
    *out++ = 'x';
    *out++ = '\'';
    for (size_t i = 0; i < len; i++) {
        *out++ = hex[key[i] >> 4];
        *out++ = hex[key[i] & 0x0f];
    }
    *out++ = '\'';
    *out = '\0';
    key_held = 1;
    pthread_mutex_unlock(&lock);
    return NOLI_VAULT_OK;
}

void noli_vault_clear_key(int reason) {
    pthread_mutex_lock(&lock);
    wipe(key_literal, sizeof key_literal);
    key_held = 0;
    refusal = reason == NOLI_VAULT_UNAVAILABLE ? NOLI_VAULT_UNAVAILABLE : NOLI_VAULT_LOCKED;
    pthread_mutex_unlock(&lock);
}

/* Runs `sql` and returns the first column of its first row (copied into
 * `out`), or the SQLite result code when there is no row. */
static int first_text(sqlite3 *db, const char *sql, char *out, size_t out_len) {
    sqlite3_stmt *statement = NULL;
    int rc = api.prepare_v2(db, sql, -1, &statement, NULL);
    if (rc != SQLITE_OK) {
        api.finalize(statement);
        return api.errcode(db);
    }
    rc = api.step(statement);
    if (rc == SQLITE_ROW) {
        const unsigned char *text = api.column_text(statement, 0);
        if (out && out_len) snprintf(out, out_len, "%s", text ? (const char *)text : "");
        api.finalize(statement);
        return text ? SQLITE_OK : SQLITE_ERROR;
    }
    api.finalize(statement);
    return rc == SQLITE_OK ? SQLITE_ERROR : api.errcode(db);
}

int noli_vault_probe(char *err, size_t err_len) {
    char path[PATH_MAX];
    pthread_mutex_lock(&lock);
    int ready = installed && target[0] != '\0';
    int held = key_held;
    int reason = refusal;
    memcpy(path, target, sizeof path);
    pthread_mutex_unlock(&lock);
    if (!ready) {
        set_error(err, err_len, "the vault is not installed");
        return NOLI_VAULT_UNAVAILABLE;
    }
    if (!held) {
        set_error(err, err_len, "no cache key is held");
        return reason;
    }

    sqlite3 *db = NULL;
    int rc = api.open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, NULL);
    if (rc != SQLITE_OK) {
        set_error(err, err_len, db ? api.errmsg(db) : "out of memory");
        int primary = db ? (api.errcode(db) & 0xff) : rc;
        api.close_v2(db);
        return primary == SQLITE_AUTH ? NOLI_VAULT_UNAVAILABLE : NOLI_VAULT_ERROR;
    }
    char version[64] = "";
    if (first_text(db, "PRAGMA cipher_version", version, sizeof version) != SQLITE_OK || version[0] == '\0') {
        set_error(err, err_len, "SQLite is not SQLCipher");
        api.close_v2(db);
        return NOLI_VAULT_NO_CIPHER;
    }
    rc = first_text(db, "SELECT count(*) FROM sqlite_schema", NULL, 0);
    int result = NOLI_VAULT_OK;
    if (rc != SQLITE_OK) {
        set_error(err, err_len, api.errmsg(db));
        result = (rc & 0xff) == SQLITE_NOTADB ? NOLI_VAULT_NOT_A_DATABASE : NOLI_VAULT_ERROR;
    }
    api.close_v2(db);
    return result;
}

int noli_vault_test_schema_readable(const char *path) {
    char resolved[PATH_MAX];
    if (!installed || !path || !canonical(path, resolved)) return -1;
    pthread_mutex_lock(&lock);
    int is_target = strcmp(resolved, target) == 0;
    pthread_mutex_unlock(&lock);
    if (is_target) return -1;
    sqlite3 *db = NULL;
    if (api.open_v2(path, &db, SQLITE_OPEN_READWRITE, NULL) != SQLITE_OK) {
        api.close_v2(db);
        return -1;
    }
    int rc = first_text(db, "SELECT count(*) FROM sqlite_schema", NULL, 0);
    api.close_v2(db);
    if (rc == SQLITE_OK) return 1;
    return (rc & 0xff) == SQLITE_NOTADB ? 0 : -1;
}

int noli_vault_test_exec(const char *path, const char *sql, char *err, size_t err_len) {
    if (!installed || !path || !sql) return SQLITE_ERROR;
    sqlite3 *db = NULL;
    int rc = api.open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, NULL);
    if (rc == SQLITE_OK) {
        sqlite3_stmt *statement = NULL;
        const char *next = sql;
        while (rc == SQLITE_OK && next && *next) {
            rc = api.prepare_v2(db, next, -1, &statement, &next);
            if (rc != SQLITE_OK) break;
            if (!statement) continue;
            int step;
            while ((step = api.step(statement)) == SQLITE_ROW) {
            }
            api.finalize(statement);
            statement = NULL;
            rc = step == 101 /* SQLITE_DONE */ ? SQLITE_OK : step;
        }
    }
    if (rc != SQLITE_OK) {
        set_error(err, err_len, db ? api.errmsg(db) : "out of memory");
        rc = db ? api.errcode(db) : rc;
    }
    api.close_v2(db);
    return rc;
}
