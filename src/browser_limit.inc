# Anonymous marks are issued only after an incorrect password. A row is live
# for the initial failure window, or until its ban ends. The client's cookie
# lasts just long enough for a ban triggered at the end of that first window.
.equ BC_SLOTS, 256
.equ BC_UNTIL, 32
.equ BC_FAILURES, 40
.equ BC_ROW_SIZE, 48
.equ BC_WINDOW, 60
.equ BC_THRESHOLD, 5
.equ BC_BAN, 900

.pushsection .bss
.balign 8
.Lbc_authors: .skip BC_SLOTS * BC_ROW_SIZE
.Lbc_readers: .skip BC_SLOTS * BC_ROW_SIZE
# The dispatcher completes an entire response before handling another request.
.Lbc_header: .skip 192
.popsection

.pushsection .rodata
.Lbc_prefix: .ascii "\r\nCache-Control: no-store\r\nSet-Cookie: "
.equ BC_PREFIX_LEN, . - .Lbc_prefix
.Lbc_author_name: .ascii "asmblog_try_s"
.equ BC_NAME_LEN, . - .Lbc_author_name
.Lbc_reader_name: .ascii "asmblog_try_r"
.Lbc_author_path: .ascii "; Path=/api/studio"
.equ BC_AUTHOR_PATH_LEN, . - .Lbc_author_path
.Lbc_reader_path: .ascii "; Path=/api/post"
.equ BC_READER_PATH_LEN, . - .Lbc_reader_path
.Lbc_attrs: .ascii "; HttpOnly; SameSite=Strict; Max-Age=960"
.equ BC_ATTRS_LEN, . - .Lbc_attrs
.Lbc_secure: .ascii "; Secure"
.equ BC_SECURE_LEN, . - .Lbc_secure
.popsection

.pushsection .text
# All public functions take rdi=request, esi=purpose (0 author, 1 reader).
# Find only an unexpired, server-issued token. Unknown and expired values
# receive exactly the same treatment as a browser without a cookie.
# Returns rax=matched row or zero, rdx=current monotonic second for a match.
.Lbc_find:
    push r12
    push r13
    push r14
    lea r12, [rip + .Lbc_authors]
    lea rax, [rip + .Lbc_readers]
    test esi, esi
    cmovnz r12, rax
    lea rsi, [rip + .Lbc_author_name]
    lea rax, [rip + .Lbc_reader_name]
    cmovnz rsi, rax
    mov edx, BC_NAME_LEN
    call http_cookie_get
    test rax, rax
    jz .Lbc_find_miss
    cmp rdx, 32
    jne .Lbc_find_miss
    mov r13, rax
    call mono_sec
    mov r14, rax
    mov ecx, BC_SLOTS
.Lbc_find_row:
    cmp [r12 + BC_UNTIL], r14
    jbe .Lbc_next
    mov rax, [r13]
    xor rax, [r12]
    mov rdx, [r13 + 8]
    xor rdx, [r12 + 8]
    or rax, rdx
    mov rdx, [r13 + 16]
    xor rdx, [r12 + 16]
    or rax, rdx
    mov rdx, [r13 + 24]
    xor rdx, [r12 + 24]
    or rax, rdx
    jz .Lbc_matched
.Lbc_next:
    add r12, BC_ROW_SIZE
    dec ecx
    jnz .Lbc_find_row
.Lbc_find_miss:
    xor eax, eax
    jmp .Lbc_find_done
.Lbc_matched:
    mov rax, r12
    mov rdx, r14
.Lbc_find_done:
    pop r14
    pop r13
    pop r12
    ret

# Returns seconds until the browser may retry, or zero if it is not blocked.
.globl browser_login_limited
browser_login_limited:
    sub rsp, 8
    call .Lbc_find
    add rsp, 8
    test rax, rax
    jz .Lbc_limited_done
    cmp qword ptr [rax + BC_FAILURES], BC_THRESHOLD
    jb .Lbc_limited_no
    mov rax, [rax + BC_UNTIL]
    sub rax, rdx
    ret
.Lbc_limited_no:
    xor eax, eax
.Lbc_limited_done:
    ret

# Returns remaining ban seconds in eax. On issuing a new mark, rdx points to
# a NUL-terminated no-store and Set-Cookie header. Otherwise rdx is zero.
.globl browser_login_failed
browser_login_failed:
    push rbx
    push r12
    push r13
    push r14
    push r15
    sub rsp, 64                     # random_token returns 64 ASCII hex bytes
    mov r12, rdi
    mov r13d, esi
    call .Lbc_find
    test rax, rax
    jz .Lbc_allocate
    cmp qword ptr [rax + BC_FAILURES], BC_THRESHOLD
    jae .Lbc_remaining
    inc qword ptr [rax + BC_FAILURES]
    cmp qword ptr [rax + BC_FAILURES], BC_THRESHOLD
    jb .Lbc_no_header
    lea rcx, [rdx + BC_BAN]
    mov [rax + BC_UNTIL], rcx
.Lbc_remaining:
    mov rax, [rax + BC_UNTIL]
    sub rax, rdx
    xor edx, edx
    jmp .Lbc_failed_done

.Lbc_allocate:
    call mono_sec
    mov r14, rax
    lea rbx, [rip + .Lbc_authors]
    lea rcx, [rip + .Lbc_readers]
    test r13d, r13d
    cmovnz rbx, rcx
    mov ecx, BC_SLOTS
.Lbc_free_row:
    cmp [rbx + BC_UNTIL], r14
    jbe .Lbc_issue
    add rbx, BC_ROW_SIZE
    dec ecx
    jnz .Lbc_free_row
    # Keep all current locks and counters. IP enforcement is independent.
.Lbc_no_header:
    xor eax, eax
    xor edx, edx
    jmp .Lbc_failed_done
.Lbc_issue:
    mov rdi, rsp
    call random_token
    test eax, eax
    jz .Lbc_no_header
    mov rdi, rbx
    mov rsi, rsp
    mov ecx, 4                      # 32 hex characters = 128 bits of entropy
    rep movsq
    add r14, BC_WINDOW
    mov [rbx + BC_UNTIL], r14
    mov qword ptr [rbx + BC_FAILURES], 1
    mov rdi, r12
    call should_set_secure_cookie
    mov r15d, eax
    lea rdi, [rip + .Lbc_header]
    lea rsi, [rip + .Lbc_prefix]
    mov ecx, BC_PREFIX_LEN
    rep movsb
    lea rsi, [rip + .Lbc_author_name]
    lea rax, [rip + .Lbc_reader_name]
    test r13d, r13d
    cmovnz rsi, rax
    mov ecx, BC_NAME_LEN
    rep movsb
    mov al, '='
    stosb
    mov rsi, rbx
    mov ecx, 4
    rep movsq
    lea rsi, [rip + .Lbc_author_path]
    mov ecx, BC_AUTHOR_PATH_LEN
    test r13d, r13d
    jz .Lbc_write_path
    lea rsi, [rip + .Lbc_reader_path]
    mov ecx, BC_READER_PATH_LEN
.Lbc_write_path:
    rep movsb
    lea rsi, [rip + .Lbc_attrs]
    mov ecx, BC_ATTRS_LEN
    rep movsb
    test r15d, r15d
    jz .Lbc_finish_header
    lea rsi, [rip + .Lbc_secure]
    mov ecx, BC_SECURE_LEN
    rep movsb
.Lbc_finish_header:
    mov byte ptr [rdi], 0
    lea rdx, [rip + .Lbc_header]
    xor eax, eax
.Lbc_failed_done:
    add rsp, 64
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    ret

# A successful author authentication may forget this browser's failures.
# Never call for a different scope or simply because a valid cookie exists.
.globl browser_login_clear
browser_login_clear:
    sub rsp, 8
    call .Lbc_find
    add rsp, 8
    test rax, rax
    jz .Lbc_clear_done
    mov rdi, rax
    xor eax, eax
    mov ecx, BC_ROW_SIZE / 8
    rep stosq
.Lbc_clear_done:
    ret
.popsection
