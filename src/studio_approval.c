#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define ASM_ENTRY __attribute__((force_align_arg_pointer))
extern int ct_memeq(const void *, const void *, size_t);
extern uint64_t mono_sec(void);

/* Pending password proofs never occupy or evict a usable author session.
 * The HTTP event loop is single-threaded; all entries die with the process. */
struct candidate { char token[64]; uint64_t until; };
static struct candidate pending[128];
static size_t next;

ASM_ENTRY int studio_dev_direct_login(void) {
    const char *s = getenv("ASMBLOG_DEV_DIRECT_LOGIN");
    return s && !strcmp(s, "1");
}

ASM_ENTRY void studio_pending_add(const char *token) {
    struct candidate *entry = &pending[next];
    next = (next + 1) % (sizeof(pending)/sizeof(pending[0]));
    memcpy(entry->token, token, 64);
    entry->until = mono_sec() + 120;
}

ASM_ENTRY int studio_pending_take(const char *token) {
    uint64_t now = mono_sec();
    for (size_t i = 0; i < sizeof(pending)/sizeof(pending[0]); ++i) {
        if (pending[i].until > now && ct_memeq(pending[i].token, token, 64)) {
            explicit_bzero(&pending[i], sizeof(pending[i]));
            return 1;
        }
    }
    return 0;
}

ASM_ENTRY void studio_pending_clear(void) { explicit_bzero(pending, sizeof(pending)); }

/* Check the loopback proxy's independent application credential. Scheme,
 * forwarded address and caller-controlled cookies do not establish trust. */
ASM_ENTRY int studio_approval_valid(const char *presented, size_t size) {
    if (size != 64) return 0;
    int fd = open("/run/asmblog-studio-approval", O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);
    if (fd < 0) return 0;
    char secret[66] = {0};
    struct stat st;
    int ok = 0;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_uid != 0 ||
        (st.st_mode & 0027) || (st.st_size != 64 && st.st_size != 65)) goto out;
    size_t length = 0;
    while (length < sizeof(secret)) {
        ssize_t n = read(fd, secret + length, sizeof(secret) - length);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) goto out;
        if (!n) break;
        length += (size_t)n;
    }
    if (length != 64 && !(length == 65 && secret[64] == '\n')) goto out;
    for (size_t i = 0; i < 64; ++i)
        if (!((secret[i] >= '0' && secret[i] <= '9') || (secret[i] >= 'a' && secret[i] <= 'f'))) goto out;
    ok = ct_memeq(secret, presented, 64);
out:
    explicit_bzero(secret, sizeof(secret));
    close(fd);
    return ok;
}
