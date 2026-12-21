#ifndef NOLI_VAULT_SQLITE_H
#define NOLI_VAULT_SQLITE_H

/*
 * Keys the cache database inside SQLite itself, so the key
 * never reaches JavaScript and nothing issues `PRAGMA key`.
 *
 * expo-sqlite is built with SQLCipher (app.config.ts: `useSQLCipher`) and
 * exports its SQLite with an `ex` prefix (`exsqlite3_*`). This file registers
 * an automatic extension that runs inside every `exsqlite3_open*`: a
 * connection to the target database file is keyed with the held raw key, or
 * refused (the open fails with SQLITE_AUTH) while no key is held. Every other
 * database is left alone. The open fails before any page is read, so a locked
 * or missing key fails closed.
 */

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define NOLI_VAULT_DB_KEY_LEN 32u

/* Results. */
#define NOLI_VAULT_OK 0
/* The key is not held because the keystore is locked (before first unlock). */
#define NOLI_VAULT_LOCKED 1
/* The key is not held because the keystore failed, or SQLCipher is missing. */
#define NOLI_VAULT_UNAVAILABLE 2
/* The database exists but the held key does not open it. */
#define NOLI_VAULT_NOT_A_DATABASE 3
/* SQLite is linked without SQLCipher: a key would be ignored. */
#define NOLI_VAULT_NO_CIPHER 4
/* Any other SQLite failure (the message is in `err`). */
#define NOLI_VAULT_ERROR 5

/*
 * Binds to expo-sqlite's SQLite and registers the keying extension once per
 * process. Returns NOLI_VAULT_OK, or NOLI_VAULT_UNAVAILABLE when the SQLCipher
 * entry points cannot be found. On Android, expo-sqlite's library must be
 * loaded first (System.loadLibrary("expo-sqlite")).
 */
int noli_vault_install(void);

/*
 * Sets the one database file connections are keyed for: an absolute path
 * whose directory exists. Until a key is held, opens of it are refused with
 * the reason given to noli_vault_clear_key (NOLI_VAULT_LOCKED by default).
 */
int noli_vault_set_target(const char *path);

/* Holds a copy of the raw 32-byte key for the target. */
int noli_vault_set_key(const uint8_t *key, size_t len);

/* Wipes the held key; opens of the target are refused with `reason`
 * (NOLI_VAULT_LOCKED or NOLI_VAULT_UNAVAILABLE). */
void noli_vault_clear_key(int reason);

/*
 * Opens the target the way expo-sqlite does (so through the extension),
 * checks that SQLCipher is active and that the schema can be read, and
 * closes it. Creates an empty encrypted database when none exists.
 * Returns NOLI_VAULT_OK, NOLI_VAULT_LOCKED / NOLI_VAULT_UNAVAILABLE (no key
 * held), NOLI_VAULT_NOT_A_DATABASE, NOLI_VAULT_NO_CIPHER or NOLI_VAULT_ERROR.
 */
int noli_vault_probe(char *err, size_t err_len);

/*
 * Tests only: opens `path`, which must not be the target (so no key is
 * applied), and returns whether its schema reads as plain SQLite:
 * 1 readable, 0 not a database (encrypted, or garbage), -1 other error.
 */
int noli_vault_test_schema_readable(const char *path);

/*
 * Tests only: opens `path` (keyed, or refused, when it is the target, like
 * any other connection) and runs `sql`. Returns the SQLite result code
 * (0 on success; 23, SQLITE_AUTH, when the vault refuses the open).
 */
int noli_vault_test_exec(const char *path, const char *sql, char *err, size_t err_len);

#ifdef __cplusplus
}
#endif

#endif /* NOLI_VAULT_SQLITE_H */
