.include "defs.inc"

# The static libc startup initializes the runtime used by libargon2.
.section .text
.globl main
main:
    jmp cli_main
