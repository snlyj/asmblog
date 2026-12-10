# Account login and password-change reauthentication share one table. Reader
# unlocks have another. Each entry stores a 16-byte IP, expiry and failure count.
.equ LOGIN_SLOT_SIZE, 32
.equ LOGIN_SLOTS, 256
.equ LOGIN_WINDOW, 60
.equ LOGIN_BAN, 900
.equ LOGIN_THRESHOLD, 5
.section .bss
.align 8
login_sources: .skip LOGIN_SLOTS * LOGIN_SLOT_SIZE
reader_sources: .skip LOGIN_SLOTS * LOGIN_SLOT_SIZE

.section .text
# parse_client_ipv6(rdi=text, rsi=len, rdx=16-byte destination) -> eax=success.
# Expand "::" so equivalent spellings share an entry. IPv4 tails use the same
# decimal parser as the listen-address setting.
parse_client_ipv6:
    lea r10, [rdi + rsi]
    mov r11, rdx
    xor r8d, r8d                  # bytes emitted
    mov r9d, -1                   # byte offset of the single permitted "::"
    cmp byte ptr [rdi], ':'
    jne .Lcip_group
    cmp rsi, 2
    jb .Lcip_invalid
    cmp byte ptr [rdi + 1], ':'
    jne .Lcip_invalid
    xor r9d, r9d
    add rdi, 2
.Lcip_group:
    cmp rdi, r10
    je .Lcip_finish
    cmp r8d, 16
    jae .Lcip_invalid
    mov rsi, rdi                  # start of current group
    xor eax, eax
.Lcip_digit:
    movzx edx, byte ptr [rdi]
    cmp dl, '.'
    je .Lcip_v4_tail
    cmp dl, ':'
    je .Lcip_emit
    sub edx, '0'
    cmp edx, 9
    jbe .Lcip_nibble
    movzx edx, byte ptr [rdi]
    or edx, 32
    sub edx, 'a'
    cmp edx, 5
    ja .Lcip_invalid
    add edx, 10
.Lcip_nibble:
    shl eax, 4
    or eax, edx
    inc rdi
    mov rcx, rdi
    sub rcx, rsi
    cmp rcx, 4
    ja .Lcip_invalid
    cmp rdi, r10
    jb .Lcip_digit
.Lcip_emit:
    cmp rdi, rsi
    je .Lcip_invalid
    xchg al, ah
    mov [r11 + r8], ax
    add r8d, 2
    cmp rdi, r10
    je .Lcip_finish
    inc rdi                      # consume separator
    cmp rdi, r10
    je .Lcip_invalid
    cmp byte ptr [rdi], ':'
    jne .Lcip_group
    cmp r9d, -1
    jne .Lcip_invalid
    mov r9d, r8d
    inc rdi
    jmp .Lcip_group

.Lcip_v4_tail:
    cmp r8d, 12
    ja .Lcip_invalid
    mov rdi, rsi
    mov rsi, r10
    sub rsi, rdi
    push r8
    push r9
    push r11
    call parse_bind_ipv4
    pop r11
    pop r9
    pop r8
    test edx, edx
    jz .Lcip_invalid
    mov [r11 + r8], eax
    add r8d, 4
.Lcip_finish:
    cmp r9d, -1
    jne .Lcip_expand
    cmp r8d, 16
    jne .Lcip_invalid
    jmp .Lcip_ok
.Lcip_expand:
    cmp r8d, 16
    jae .Lcip_invalid
    mov eax, 16
.Lcip_shift_tail:
    cmp r8d, r9d
    je .Lcip_zero
    dec r8d
    dec eax
    mov dl, [r11 + r8]
    mov [r11 + rax], dl
    jmp .Lcip_shift_tail
.Lcip_zero:
    cmp eax, r9d
    je .Lcip_ok
    dec eax
    mov byte ptr [r11 + rax], 0
    jmp .Lcip_zero
.Lcip_ok:
    mov eax, 1
    ret
.Lcip_invalid:
    xor eax, eax
    ret

# login_source_key(rdi=&req, rsi=key_out). Only the local reverse proxy may
# supply X-AsmBlog-Client-IP. Unknown representations fall back to the socket.
login_source_key:
    push r12
    push r13
    push r14
    mov r12, rdi
    mov r13, rsi
    mov r14d, [r12 + REQ_PEER_IP]
    cmp r14b, 127
    jne .Lsource_v4
    mov rdi, [r12 + REQ_CLIENT_IP_PTR]
    mov rsi, [r12 + REQ_CLIENT_IP_LEN]
    test rsi, rsi
    jz .Lsource_v4
    cmp rsi, 45
    ja .Lsource_v4
    call parse_bind_ipv4
    test edx, edx
    jz .Lsource_v6
    mov r14d, eax
    jmp .Lsource_v4
.Lsource_v6:
    mov rdi, [r12 + REQ_CLIENT_IP_PTR]
    mov rsi, [r12 + REQ_CLIENT_IP_LEN]
    mov rdx, r13
    call parse_client_ipv6
    test eax, eax
    jnz .Lsource_done
.Lsource_v4:
    mov qword ptr [r13], 0
    mov dword ptr [r13 + 8], 0xffff0000   # ::ffff:a.b.c.d
    mov [r13 + 12], r14d
.Lsource_done:
    pop r14
    pop r13
    pop r12
    ret

# Return existing active record, or prepare an expired record without activating
# it. New sources are throttled if every slot is live. No active ban is evicted.
# rax=record or 0, rdx=monotonic now. If full, r11=earliest active expiry.
login_find_slot:
    sub rsp, 24
    lea rax, [rip + login_sources]
    lea rcx, [rip + reader_sources]
    test esi, esi                # 0 = Studio, 1 = protected articles
    cmovnz rax, rcx
    mov [rsp + 16], rax
    mov rsi, rsp
    call login_source_key
    call mono_sec
    mov rdx, rax
    mov r8, [rsp]
    mov r9, [rsp + 8]
    mov rdi, [rsp + 16]
    add rsp, 24
    mov ecx, LOGIN_SLOTS
    xor eax, eax
    mov r11, -1
.Lslot_scan:
    mov r10, [rdi + 16]
    cmp r10, rdx
    jbe .Lslot_expired
    cmp r10, r11
    cmovb r11, r10
    cmp [rdi], r8
    jne .Lslot_next
    cmp [rdi + 8], r9
    jne .Lslot_next
    mov rax, rdi
    ret
.Lslot_expired:
    test rax, rax
    cmovz rax, rdi
.Lslot_next:
    add rdi, LOGIN_SLOT_SIZE
    dec ecx
    jnz .Lslot_scan
    test rax, rax
    jz .Lslot_done
    mov [rax], r8
    mov [rax + 8], r9
    mov qword ptr [rax + 24], 0
.Lslot_done:
    ret

# Source policy. Both operations return remaining whole seconds, or zero.
.Lip_limited:
    sub rsp, 8
    call login_find_slot
    add rsp, 8
    test rax, rax
    jz .Lip_full
    cmp qword ptr [rax + 24], LOGIN_THRESHOLD
    jb .Lip_allowed
    mov rax, [rax + 16]
    sub rax, rdx
    ret
.Lip_failed:
    sub rsp, 8
    call login_find_slot
    add rsp, 8
    test rax, rax
    jz .Lip_full
    cmp qword ptr [rax + 24], 0
    jne .Lip_increment
    lea rcx, [rdx + LOGIN_WINDOW]
    mov [rax + 16], rcx
.Lip_increment:
    inc qword ptr [rax + 24]
    cmp qword ptr [rax + 24], LOGIN_THRESHOLD
    jb .Lip_allowed
    add rdx, LOGIN_BAN
    mov [rax + 16], rdx
    mov eax, LOGIN_BAN
    ret
.Lip_full:
    mov rax, r11
    sub rax, rdx
    ret
.Lip_allowed:
    xor eax, eax
    ret

# The dispatcher is single-threaded. Only a failed password consumes a slot.
# Return the larger IP/browser delay in eax. rdx optionally carries a new
# browser cookie after a failure; pre-checks never issue cookies.
studio_login_limited:
    xor esi, esi
    jmp .Lboth_limited
reader_unlock_limited:
    mov esi, 1
.Lboth_limited:
    push rdi
    push rsi
    sub rsp, 8
    call .Lip_limited
    mov [rsp], eax
    mov rdi, [rsp + 16]
    mov esi, [rsp + 8]
    call browser_login_limited
    xor edx, edx
    jmp .Lcombine_wait
studio_login_failed:
    xor esi, esi
    jmp .Lboth_failed
reader_unlock_failed:
    mov esi, 1
.Lboth_failed:
    push rdi
    push rsi
    sub rsp, 8
    call .Lip_failed
    mov [rsp], eax
    mov rdi, [rsp + 16]
    mov esi, [rsp + 8]
    call browser_login_failed
.Lcombine_wait:
    cmp eax, [rsp]
    cmovb eax, [rsp]
    add rsp, 24
    ret
studio_login_succeeded:
    push rdi
    xor esi, esi
    call login_find_slot
    test rax, rax
    jz .Llogin_cleared
    mov qword ptr [rax + 16], 0
.Llogin_cleared:
    pop rdi
    xor esi, esi
    jmp browser_login_clear
