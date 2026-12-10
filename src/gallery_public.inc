# The Studio collection is private. Old Studio versions put local filenames
# in "title", indistinguishable from handwritten labels. Publish only fields
# used by gallery readers. "publicTitle" is written upon an explicit title edit.
.pushsection .rodata
# type (1 = string, 2 = unsigned integer), length, key bytes
.Lgallery_keys:
    .byte 1, 2; .ascii "id"
    .byte 1, 3; .ascii "url"
    .byte 1, 5; .ascii "thumb"
    .byte 1, 3; .ascii "tag"
    .byte 1, 4; .ascii "note"
    .byte 1, 4; .ascii "date"
    .byte 2, 5; .ascii "width"
    .byte 2, 6; .ascii "height"
.Lgallery_explicit_title:
    .byte 1, 11; .ascii "publicTitle"
    .byte 0
.Lgallery_title_key: .ascii "title"
.popsection
.pushsection .bss
.Lgallery_source: .skip 262144
.popsection

# render_public_gallery() -> length in g_render_page, or a negative error.
# Each emitted byte replaces source bytes of equal or greater length, so the
# projection always fits in g_render_page. Shared by HTTP and static export.
.globl render_public_gallery
render_public_gallery:
    sub rsp, 8
    lea rdi, [rip + p_gallery_json]
    lea rsi, [rip + .Lgallery_source]
    mov edx, 262144
    call read_file_buf
    add rsp, 8
    cmp rax, -2
    je .Lgp_absent
    cmp rax, 262144
    jae .Lgp_unreadable
    mov rdx, rax
    lea rsi, [rip + .Lgallery_source]
    jmp project_gallery
.Lgp_absent:
    mov word ptr [rip + g_render_page], 0x5d5b
    mov eax, 2
    ret
.Lgp_unreadable:
    mov rax, -22
    ret

# Also validate the public projection before replacing the author's collection.
.globl project_gallery
project_gallery:
    push rbx
    push r12
    push r13
    push r14
    push r15
    lea rdi, [rip + g_render_page]
    lea r8, [rsi + rdx]
    call .Lgp_peek
    cmp al, '['
    jne .Lgp_bad
    stosb
    inc rsi
    call .Lgp_peek
    cmp al, ']'
    je .Lgp_end
.Lgp_row:
    cmp al, '{'
    jne .Lgp_bad
    stosb
    inc rsi
    xor r14d, r14d                # number of published members of this row
    call .Lgp_peek
    cmp al, '}'
    je .Lgp_row_end
.Lgp_member:
    cmp al, '"'
    jne .Lgp_bad
    lea r12, [rsi + 1]
    call .Lgp_string
    jc .Lgp_bad
    mov r11, rsi
    sub r11, r12
    dec r11                      # length excluding the closing quote
    lea rbx, [rip + .Lgallery_keys]
.Lgp_key:
    movzx r13d, byte ptr [rbx]
    test r13d, r13d
    jz .Lgp_separator
    movzx r15d, byte ptr [rbx + 1]
    cmp r15, r11
    jne .Lgp_key_next
    xor ecx, ecx
.Lgp_key_byte:
    mov al, [r12 + rcx]
    cmp al, [rbx + rcx + 2]
    jne .Lgp_key_next
    inc rcx
    cmp rcx, r15
    jb .Lgp_key_byte
    lea rax, [rip + .Lgallery_explicit_title]
    cmp rbx, rax
    lea rbx, [rbx + 2]
    jne .Lgp_separator
    lea rbx, [rip + .Lgallery_title_key]
    mov r15d, 5
    jmp .Lgp_separator
.Lgp_key_next:
    lea rbx, [rbx + r15 + 2]
    jmp .Lgp_key
.Lgp_separator:
    call .Lgp_peek
    cmp al, ':'
    jne .Lgp_bad
    inc rsi
    call .Lgp_peek
    mov r12, rsi                 # raw value token, including any JSON quotes
    test r13d, r13d
    jz .Lgp_skip_unknown
    cmp r13d, 2
    je .Lgp_integer
    cmp al, '"'
    jne .Lgp_skip_unknown        # optional field may be null in older rows
    call .Lgp_string
    jc .Lgp_bad
    jmp .Lgp_emit
.Lgp_integer:
    cmp al, '0'
    jb .Lgp_skip_unknown
    cmp al, '9'
    ja .Lgp_skip_unknown
.Lgp_digit:
    inc rsi
    cmp rsi, r8
    jae .Lgp_bad
    mov al, [rsi]
    sub al, '0'
    cmp al, 9
    jbe .Lgp_digit
.Lgp_emit:
    test r14d, r14d
    jz .Lgp_emit_key
    mov al, ','
    stosb
.Lgp_emit_key:
    inc r14d
    mov al, '"'
    stosb
    mov rdx, rsi
    mov rsi, rbx
    mov rcx, r15
    rep movsb
    mov al, '"'
    stosb
    mov al, ':'
    stosb
    mov rcx, rdx
    sub rcx, r12
    mov rsi, r12
    rep movsb
    jmp .Lgp_delimiter
.Lgp_skip_unknown:
    # Skip an entire private or unrecognized value including nested strings
    # and containers. Its contents must never be parsed as sibling members.
    xor r9d, r9d
.Lgp_skip_byte:
    cmp rsi, r8
    jae .Lgp_bad
    mov al, [rsi]
    cmp al, '"'
    jne .Lgp_skip_bracket
    call .Lgp_string
    jc .Lgp_bad
    jmp .Lgp_skip_byte
.Lgp_skip_bracket:
    cmp al, '{'
    je .Lgp_skip_open
    cmp al, '['
    je .Lgp_skip_open
    cmp al, ']'
    je .Lgp_skip_close
    cmp al, '}'
    je .Lgp_skip_close
    cmp al, ','
    jne .Lgp_skip_advance
    test r9d, r9d
    jz .Lgp_delimiter
    jmp .Lgp_skip_advance
.Lgp_skip_close:
    test r9d, r9d
    jz .Lgp_delimiter
    dec r9d
    jmp .Lgp_skip_advance
.Lgp_skip_open:
    inc r9d
.Lgp_skip_advance:
    inc rsi
    jmp .Lgp_skip_byte
.Lgp_delimiter:
    call .Lgp_peek
    cmp al, '}'
    je .Lgp_row_end
    cmp al, ','
    jne .Lgp_bad
    inc rsi
    call .Lgp_peek
    jmp .Lgp_member
.Lgp_row_end:
    stosb
    inc rsi
    call .Lgp_peek
    cmp al, ']'
    je .Lgp_end
    cmp al, ','
    jne .Lgp_bad
    stosb
    inc rsi
    call .Lgp_peek
    jmp .Lgp_row
.Lgp_end:
    stosb
    inc rsi
    call .Lgp_peek
    cmp rsi, r8
    jne .Lgp_bad
    lea rdx, [rip + g_render_page]
    mov rax, rdi
    sub rax, rdx
    jmp .Lgp_return
.Lgp_bad:
    mov rax, -22
.Lgp_return:
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    ret

# Skip JSON whitespace; return the next byte or zero at end of input.
.Lgp_peek:
    cmp rsi, r8
    jae .Lgp_eof
    mov al, [rsi]
    cmp al, ' '
    je .Lgp_space
    cmp al, 9
    jb .Lgp_nonspace
    cmp al, 10
    jbe .Lgp_space
    cmp al, 13
    jne .Lgp_nonspace
.Lgp_space:
    inc rsi
    jmp .Lgp_peek
.Lgp_eof:
    xor eax, eax
.Lgp_nonspace:
    ret

# Input points at an opening quote. Leave it just after the closing quote.
.Lgp_string:
    inc rsi
.Lgp_string_byte:
    cmp rsi, r8
    jae .Lgp_string_bad
    lodsb
    cmp al, 0x20
    jb .Lgp_string_bad
    cmp al, '"'
    je .Lgp_string_done
    cmp al, 0x5c                 # JSON escape
    jne .Lgp_string_byte
    cmp rsi, r8
    jae .Lgp_string_bad
    inc rsi
    jmp .Lgp_string_byte
.Lgp_string_done:
    clc
    ret
.Lgp_string_bad:
    stc
    ret
