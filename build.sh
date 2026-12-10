#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build

SRCS=(
    src/syscall.s
    src/mem.s
    src/sha256.s
    src/config.s
    src/http.s
    src/router.s
    src/static.s
    src/markdown.s
    src/template.s
    src/store.s
    src/handlers.s
    src/studio.s
    src/stats.s
    src/backup.s
    src/net_epoll.s
    src/cli.s
    src/main.s
)

OBJS=()
for s in "${SRCS[@]}"; do
    base=$(basename "$s" .s)
    obj="build/${base}.o"
    as --64 -I src --gdwarf-5 -o "$obj" "$s"
    OBJS+=("$obj")
done

cc -std=c11 -O2 -Wall -Wextra -Werror -c -o build/password.o src/password.c
cc -std=c11 -O2 -Wall -Wextra -Werror -c -o build/studio_approval.o src/studio_approval.c
cc -static -no-pie -Wl,-z,noexecstack -o asmblog "${OBJS[@]}" build/password.o build/studio_approval.o -largon2 -pthread
if [ "${1:-}" = "--strip" ]; then
    strip --strip-all asmblog
fi
ls -lh asmblog
file asmblog
