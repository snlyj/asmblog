#define _GNU_SOURCE
#include <argon2.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <unistd.h>

/* The assembly core predates the libc ABI at some internal call sites. */
#define ASM_ENTRY __attribute__((force_align_arg_pointer))
#define ENCODED_CAP 128
#define TAG "s256:"
#define PHC_PREFIX TAG "$argon2id$v=19$m=19456,t=2,p=1$"

extern void sha256_hex(const void *, size_t, char *);
extern int ct_memeq(const void *, const void *, size_t);

static int hex_digit(char c) {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

static int base64_digit(char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
           (c >= '0' && c <= '9') || c == '+' || c == '/';
}

/* Restrict the library to the profile we issue. Untrusted on-disk parameters
 * must never select arbitrary memory, parallelism, or running time. */
ASM_ENTRY int password_format(const char *value, size_t length) {
    if (length == 64) {
        for (size_t i = 0; i < length; ++i) if (!hex_digit(value[i])) return 0;
        return 1;
    }
    const size_t prefix = sizeof(PHC_PREFIX) - 1;
    if (length != prefix + 22 + 1 + 43 || memcmp(value, PHC_PREFIX, prefix)) return 0;
    for (size_t i = prefix; i < length; ++i) {
        if (i == prefix + 22 ? value[i] != '$' : !base64_digit(value[i])) return 0;
    }
    return 2;
}

static size_t wrap_digest(const char hex[64], char out[ENCODED_CAP]) {
    unsigned char salt[16];
    size_t n = 0;
    while (n < sizeof(salt)) {
        ssize_t r = getrandom(salt + n, sizeof(salt) - n, 0);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) return 0;
        n += (size_t)r;
    }
    const size_t tag = sizeof(TAG) - 1;
    memcpy(out, TAG, tag);
    if (argon2id_hash_encoded(2, 19456, 1, hex, 64, salt, sizeof(salt),
                              32, out + tag, ENCODED_CAP - tag) != ARGON2_OK) {
        explicit_bzero(out, ENCODED_CAP);
        return 0;
    }
    return strlen(out);
}

/* Hash the lowercase hex SHA-256 digest, not raw password bytes, so all
 * existing verifiers can be upgraded offline without asking for passwords. */
ASM_ENTRY size_t password_hash(const char *password, size_t length, char out[ENCODED_CAP]) {
    char hex[65] = {0};
    sha256_hex(password, length, hex);
    size_t written = wrap_digest(hex, out);
    explicit_bzero(hex, sizeof(hex));
    return written;
}

/* Return 1 on match, 0 for a mismatch, -2 on resource or format errors. */
ASM_ENTRY int password_matches(const char *password, size_t length, const char *stored, size_t size) {
    int format = password_format(stored, size);
    if (!format) return -2;
    char hex[65] = {0}, copy[ENCODED_CAP];
    sha256_hex(password, length, hex);
    memcpy(copy, stored, size);
    copy[size] = 0;
    int result;
    if (format == 1) {
        for (size_t i = 0; i < size; ++i)
            if (copy[i] >= 'A' && copy[i] <= 'F') copy[i] += 'a' - 'A';
        result = ct_memeq(hex, copy, size);
    } else {
        int rc = argon2id_verify(copy + sizeof(TAG)-1, hex, 64);
        result = rc == ARGON2_OK ? 1 : (rc == ARGON2_VERIFY_MISMATCH ? 0 : -2);
    }
    explicit_bzero(hex, sizeof(hex));
    explicit_bzero(copy, sizeof(copy));
    return result;
}

ASM_ENTRY int dev_plaintext_backup(void) {
    const char *s = getenv("ASMBLOG_DEV_PLAINTEXT_BACKUP");
    return s && !strcmp(s, "1");
}

ASM_ENTRY int do_cmd_hashpass(int argc, char **argv) {
    char input[257] = {0}, output[ENCODED_CAP] = {0};
    char *password = input;
    int wrap = argc == 3 && !strcmp(argv[2], "--wrap-sha256-stdin");
    if (argc > 3) return 1;
    size_t len;
    if (argc == 3 && !wrap) {
        password = argv[2]; /* Legacy caller; prefer terminal or stdin. */
        len = strlen(password);
    } else if (!wrap && isatty(STDIN_FILENO)) {
        password = getpass("Studio password: ");
        if (!password) return 1;
        len = strlen(password);
    } else {
        len = fread(input, 1, sizeof(input), stdin);
        if (ferror(stdin) || (len == sizeof(input) && fgetc(stdin) != EOF)) {
            explicit_bzero(input, sizeof(input));
            return 1;
        }
        if (len && input[len-1] == '\n') {
            --len;
            if (len && input[len-1] == '\r') --len;
        }
    }
    size_t written = 0;
    if (len && len <= 255 && !memchr(password, 0, len)) {
        if (!wrap) {
            written = password_hash(password, len, output);
        } else if (len == 64 && password_format(password, len) == 1) {
            for (size_t i = 0; i < 64; ++i)
                if (password[i] >= 'A' && password[i] <= 'F') password[i] += 'a' - 'A';
            written = wrap_digest(password, output);
        }
    }
    explicit_bzero(password, len);
    if (!written) {
        fputs("Unable to generate password verifier.\n", stderr);
        return 1;
    }
    int ok = printf("studio_pass_sha256 = %s\n", output) > 0 && !fflush(stdout);
    explicit_bzero(output, sizeof(output));
    return ok ? 0 : 1;
}
