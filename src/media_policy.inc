# Local upload visibility is derived from exact URL paths present in published
# content. A null owner means a public reference. A post pointer grants access
# only to readers of that locked post. Unreferenced uploads are author-only.
.equ MEDIA_BUCKETS, 2048
.equ MEDIA_REF_LIMIT, 16384
.equ MEDIA_REF_SIZE, 280          # next, owner, length, 256 filename bytes
.section .bss
.align 8
media_buckets: .skip MEDIA_BUCKETS * 8
media_refs: .skip MEDIA_REF_LIMIT * MEDIA_REF_SIZE
media_nrefs: .quad 0
media_ready: .quad 0
media_stamp: .skip 96
media_current_stamp: .skip 96
media_json: .skip 262144
.section .rodata
media_prefix: .ascii "/uploads/"
media_gallery: .asciz "content/gallery.json"
media_bgm: .asciz "content/bgm.json"
.section .text

# Fingerprint both collections for direct file edits as well as Studio saves.
# Track inode, size, modification and change timestamps, including nanoseconds.
media_read_stamp:
    push rbx
    push r12
    sub rsp, STAT_SIZE_STRUCT
    lea r12, [rip + media_current_stamp]
    xor ebx, ebx
.Lmst_file:
    lea rdi, [rip + media_gallery]
    test ebx, ebx
    jz .Lmst_stat
    lea rdi, [rip + media_bgm]
.Lmst_stat:
    mov rsi, rsp
    call sys_stat
    cmp rax, -2
    je .Lmst_absent
    test rax, rax
    js .Lmst_ret
    mov rax, [rsp + STAT_INO]
    mov [r12], rax
    mov rax, [rsp + STAT_SIZE]
    mov [r12 + 8], rax
    lea rsi, [rsp + STAT_MTIME]
    lea rdi, [r12 + 16]
    mov edx, 32
    call xmemcpy
    jmp .Lmst_next
.Lmst_absent:
    mov rdi, r12
    xor esi, esi
    mov edx, 48
    call xmemset
.Lmst_next:
    add r12, 48
    inc ebx
    cmp ebx, 2
    jb .Lmst_file
    xor eax, eax
.Lmst_ret:
    add rsp, STAT_SIZE_STRUCT
    pop r12
    pop rbx
    ret

# rdi=name, rsi=length -> address of hash bucket. Every match also compares
# the full spelling, so hash collisions never confer access.
media_bucket:
    mov eax, 2166136261
    xor ecx, ecx
.Lmb_byte:
    cmp rcx, rsi
    jae .Lmb_done
    movzx edx, byte ptr [rdi + rcx]
    xor eax, edx
    imul eax, eax, 16777619
    inc rcx
    jmp .Lmb_byte
.Lmb_done:
    and eax, MEDIA_BUCKETS - 1
    lea rcx, [rip + media_buckets]
    lea rax, [rcx + rax*8]
    ret

# rdi=name, rsi=length, rdx=owner
media_add:
    push rbx
    push r12
    push r13
    push r14
    push r15
    mov r12, rdi
    mov r13, rsi
    mov r14, rdx
    call media_bucket
    mov r15, rax
    mov rbx, [rax]
.Lma_find:
    test rbx, rbx
    jz .Lma_new
    cmp r14, [rbx + 8]
    jne .Lma_next
    cmp r13, [rbx + 16]
    jne .Lma_next
    mov rdi, r12
    lea rsi, [rbx + 24]
    mov rdx, r13
    call xmemeq
    test eax, eax
    jnz .Lma_ok
.Lma_next:
    mov rbx, [rbx]
    jmp .Lma_find
.Lma_new:
    mov rax, [rip + media_nrefs]
    cmp rax, MEDIA_REF_LIMIT
    jae .Lma_full
    inc qword ptr [rip + media_nrefs]
    imul rax, rax, MEDIA_REF_SIZE
    lea rbx, [rip + media_refs]
    add rbx, rax
    mov rcx, [r15]
    mov [rbx], rcx
    mov [r15], rbx
    mov [rbx + 8], r14
    mov [rbx + 16], r13
    lea rdi, [rbx + 24]
    mov rsi, r12
    mov rdx, r13
    call xmemcpy
.Lma_ok:
    xor eax, eax
    jmp .Lma_ret
.Lma_full:
    mov rax, -28
.Lma_ret:
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    ret

# Scan a public or protected source for local URL tokens (raw Markdown,
# collection JSON and URL settings), including ?orig=/uploads/... pairs.
media_scan:
    test rsi, rsi
    jz .Lms_empty
    test rdi, rdi
    jz .Lms_invalid
    push rbx
    push r12
    push r13
    push r14
    push r15
    sub rsp, 288                  # sbuf and 257-byte decode buffer
    mov r12, rdi                  # source start
    lea r13, [rdi + rsi]          # end
    mov r14, rdx                  # owner, or 0
    mov rbx, rdi
.Lms_find:
    lea rax, [rbx + 9]
    cmp rax, r13
    ja .Lms_done
    cmp byte ptr [rbx], '='
    je .Lms_url_arg
    mov rax, [rip + media_prefix]
    cmp [rbx], rax
    jne .Lms_step
    cmp byte ptr [rbx + 8], '/'
    jne .Lms_step
    mov rdi, rbx
    cmp rdi, r12
    je .Lms_path
    call media_token_boundary
    jc .Lms_path
    # Also accept the configured absolute site URL, at a token boundary.
    mov rsi, [rip + g_cfg_site_url_len]
    lea rdx, [rip + g_cfg_site_url]
    test rsi, rsi
    jz .Lms_step
    cmp byte ptr [rdx + rsi - 1], '/'
    jne .Lms_abs
    dec rsi
.Lms_abs:
    mov rdi, rbx
    sub rdi, rsi
    cmp rdi, r12
    jb .Lms_step
    je .Lms_abs_cmp
    call media_token_boundary
    jnc .Lms_step
.Lms_abs_cmp:
    mov rcx, rsi
    call xslice_eq
    test eax, eax
    jz .Lms_step
.Lms_path:
    add rbx, 9
    mov r15, rbx
.Lms_name:
    cmp rbx, r13
    jae .Lms_add
    mov al, [rbx]
    cmp al, 32
    jbe .Lms_add
    cmp al, '?'
    je .Lms_add
    cmp al, '#'
    je .Lms_add
    cmp al, '"'
    je .Lms_add
    cmp al, 39                    # single quote
    je .Lms_add
    cmp al, ')'
    je .Lms_add
    cmp al, '<'
    je .Lms_add
    cmp al, '>'
    je .Lms_add
    inc rbx
    jmp .Lms_name
.Lms_add:
    mov rax, rbx
    sub rax, r15
    jz .Lms_step
    cmp rax, 768                  # maximum encoded length of a 256-byte path
    ja .Lms_step
    mov rdi, rsp
    lea rsi, [rsp + 24]
    mov edx, 257
    call sb_init
    mov rdi, rsp
    mov rsi, r15
    mov rdx, rbx
    sub rdx, r15
    call sb_url_decode
    lea rdi, [rsp + 24]
    mov rsi, [rsp + SB_LEN]
    call is_safe_relpath
    test eax, eax
    jz .Lms_step
    lea rdi, [rsp + 24]
    mov rsi, [rsp + SB_LEN]
    mov rdx, r14
    call media_add
    test rax, rax
    js .Lms_ret
.Lms_step:
    inc rbx
    jmp .Lms_find
.Lms_url_arg:
    mov rax, rbx
    sub rax, r12
    cmp rax, 5
    jb .Lms_step
    cmp dword ptr [rbx - 4], 0x6769726f     # orig
    jne .Lms_poster_arg
    mov al, [rbx - 5]
    jmp .Lms_check_sep
.Lms_poster_arg:
    cmp rax, 7
    jb .Lms_step
    cmp dword ptr [rbx - 6], 0x74736f70     # post
    jne .Lms_step
    cmp word ptr [rbx - 2], 0x7265          # er
    jne .Lms_step
    mov al, [rbx - 7]
.Lms_check_sep:
    cmp al, '?'
    je .Lms_check_encoding
    cmp al, '&'
    jne .Lms_step
.Lms_check_encoding:
    lea rdi, [rbx + 1]
    cmp byte ptr [rdi], '%'
    je .Lms_decode_arg
    cmp dword ptr [rdi], 0x70747468         # http%3A or https%3A
    jne .Lms_step
    cmp byte ptr [rdi + 4], '%'
    je .Lms_decode_arg
    cmp word ptr [rdi + 4], 0x2573
    jne .Lms_step
.Lms_decode_arg:
    mov rsi, r13
    sub rsi, rdi
    mov rdx, r14
    call media_encoded_arg
    test rax, rax
    js .Lms_ret
    jmp .Lms_step
.Lms_done:
    xor eax, eax
.Lms_ret:
    add rsp, 288
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    ret
.Lms_empty:
    xor eax, eax
    ret
.Lms_invalid:
    mov rax, -5
    ret

# Carry set if the previous character begins a URL in Markdown/HTML/JSON.
media_token_boundary:
    mov al, [rdi - 1]
    cmp al, 33
    jb .Lmt_yes
    cmp al, '"'
    je .Lmt_yes
    cmp al, 39
    je .Lmt_yes
    cmp al, '('
    je .Lmt_yes
    cmp al, '='
    je .Lmt_yes
    cmp al, '<'
    je .Lmt_yes
    clc
    ret
.Lmt_yes:
    stc
    ret

# Decode a nested original/poster URL as URLSearchParams does, then decode its
# local pathname as the media server does. Never index a different origin.
media_encoded_arg:
    push rbx
    push r12
    push r13
    push r14
    sub rsp, 2352                 # sbuf, 2049-byte URL, 257-byte path
    mov r12, rdi
    mov r14, rdx
    xor ebx, ebx
.Lmea_token:
    cmp rbx, rsi
    jae .Lmea_decode
    cmp ebx, 2048
    jae .Lmea_skip
    mov al, [r12 + rbx]
    cmp al, 32
    jbe .Lmea_decode
    cmp al, '"'
    je .Lmea_decode
    cmp al, 39
    je .Lmea_decode
    cmp al, ')'
    je .Lmea_decode
    cmp al, '>'
    je .Lmea_decode
    cmp al, '&'
    je .Lmea_decode
    cmp al, '#'
    je .Lmea_decode
    inc rbx
    jmp .Lmea_token
.Lmea_decode:
    mov rdi, rsp; lea rsi, [rsp + 24]; mov edx, 2049; call sb_init
    mov rdi, rsp; mov rsi, r12; mov rdx, rbx; call sb_url_decode
    lea r12, [rsp + 24]
    mov r13, [rsp + SB_LEN]
    test r13, r13
    jz .Lmea_skip
    cmp byte ptr [r12], '/'
    je .Lmea_prefix
    lea rsi, [rip + g_cfg_site_url]
    mov rbx, [rip + g_cfg_site_url_len]
    test rbx, rbx
    jz .Lmea_skip
    cmp byte ptr [rsi + rbx - 1], '/'
    jne .Lmea_origin
    dec rbx
.Lmea_origin:
    cmp r13, rbx
    jb .Lmea_skip
    mov rdi, r12; mov rdx, rbx; call xmemeq
    test eax, eax
    jz .Lmea_skip
    add r12, rbx
    sub r13, rbx
.Lmea_prefix:
    cmp r13, 9
    jbe .Lmea_skip
    mov rdi, r12; lea rsi, [rip + media_prefix]; mov edx, 9; call xmemeq
    test eax, eax
    jz .Lmea_skip
    add r12, 9
    sub r13, 9
    xor ebx, ebx
.Lmea_path:
    cmp rbx, r13
    jae .Lmea_name
    mov al, [r12 + rbx]
    cmp al, '?'
    je .Lmea_name
    cmp al, '#'
    je .Lmea_name
    inc rbx
    jmp .Lmea_path
.Lmea_name:
    mov rdi, rsp; lea rsi, [rsp + 2080]; mov edx, 257; call sb_init
    mov rdi, rsp; mov rsi, r12; mov rdx, rbx; call sb_url_decode
    lea rdi, [rsp + 2080]; mov rsi, [rsp + SB_LEN]; call is_safe_relpath
    test eax, eax
    jz .Lmea_skip
    lea rdi, [rsp + 2080]; mov rsi, [rsp + SB_LEN]; mov rdx, r14; call media_add
    jmp .Lmea_ret
.Lmea_skip:
    xor eax, eax
.Lmea_ret:
    add rsp, 2352
    pop r14
    pop r13
    pop r12
    pop rbx
    ret

media_rebuild:
    push rbx
    push r12
    push r13
    mov qword ptr [rip + media_ready], 0
    mov rax, [rip + store_input_error]
    test rax, rax
    js .Lmr_ret
    call media_read_stamp
    test rax, rax
    js .Lmr_ret
    lea rdi, [rip + media_stamp]
    lea rsi, [rip + media_current_stamp]
    mov edx, 96
    call xmemcpy
    lea rdi, [rip + media_buckets]
    xor esi, esi
    mov edx, MEDIA_BUCKETS * 8
    call xmemset
    mov qword ptr [rip + media_nrefs], 0
    lea rdi, [rip + g_cfg_avatar]
    mov rsi, [rip + g_cfg_avatar_len]
    xor edx, edx
    call media_scan
    test rax, rax
    js .Lmr_ret
    lea rdi, [rip + g_cfg_banner]
    mov rsi, [rip + g_cfg_banner_len]
    xor edx, edx
    call media_scan
    test rax, rax
    js .Lmr_ret
    xor ebx, ebx
.Lmr_collection:
    test ebx, ebx
    jnz .Lmr_bgm
    # A path in an unpublished title or private Studio extension must not
    # make the referenced upload available to visitors or static exports.
    call render_public_gallery
    test rax, rax
    js .Lmr_ret
    lea rdi, [rip + g_render_page]
    jmp .Lmr_scan_collection
.Lmr_bgm:
    lea rdi, [rip + media_bgm]
    lea rsi, [rip + media_json]
    mov edx, 262144
    call read_file_buf
    cmp rax, -2
    je .Lmr_next_file
    test rax, rax
    js .Lmr_ret
    cmp rax, 262144
    je .Lmr_too_large
    lea rdi, [rip + media_json]
.Lmr_scan_collection:
    mov rsi, rax
    xor edx, edx
    call media_scan
    test rax, rax
    js .Lmr_ret
.Lmr_next_file:
    inc ebx
    cmp ebx, 2
    jb .Lmr_collection
    xor ebx, ebx
.Lmr_post:
    cmp rbx, [rip + g_post_count]
    jae .Lmr_ready
    lea rax, [rip + g_post_ptrs]
    mov r12, [rax + rbx*8]
    cmp qword ptr [r12 + POST_DRAFT], 0
    jne .Lmr_next_post           # always author-only unless published elsewhere
    xor r13d, r13d
    cmp qword ptr [r12 + POST_PASS_LEN], 0
    je .Lmr_post_refs
    mov r13, r12
.Lmr_post_refs:
    mov rdi, [r12 + POST_COVER_PTR]
    mov rsi, [r12 + POST_COVER_LEN]
    mov rdx, r13
    call media_scan
    test rax, rax
    js .Lmr_ret
    mov rdi, [r12 + POST_MD_PTR]
    mov rsi, [r12 + POST_MD_LEN]
    mov rdx, r13
    call media_scan
    test rax, rax
    js .Lmr_ret
.Lmr_next_post:
    inc rbx
    jmp .Lmr_post
.Lmr_ready:
    mov qword ptr [rip + media_ready], 1
    xor eax, eax
    jmp .Lmr_ret
.Lmr_too_large:
    mov rax, -27
.Lmr_ret:
    pop r13
    pop r12
    pop rbx
    ret

# media_access(rdi=name, rsi=len, rdx=req or NULL for static export)
# 1 public, 2 authorized private, 0 guest denied, negative on index failure.
.globl media_access
media_access:
    push rbx
    push r12
    push r13
    push r14
    push r15
    mov r12, rdi
    mov r13, rsi
    mov r14, rdx
    xor r15d, r15d
    # Exports have already rebuilt their catalog from disk under the build lock.
    test r14, r14
    jz .Lmac_index
    call media_read_stamp
    test rax, rax
    js .Lmac_error
    lea rdi, [rip + media_stamp]
    lea rsi, [rip + media_current_stamp]
    mov edx, 96
    call xmemeq
    test eax, eax
    jnz .Lmac_index
    call media_rebuild
.Lmac_index:
    cmp qword ptr [rip + media_ready], 0
    je .Lmac_error
    mov rdi, r12
    mov rsi, r13
    call media_bucket
    mov rbx, [rax]
.Lmac_find:
    test rbx, rbx
    jz .Lmac_author
    cmp [rbx + 16], r13
    jne .Lmac_next
    lea rdi, [rbx + 24]
    mov rsi, r12
    mov rdx, r13
    call xmemeq
    test eax, eax
    jz .Lmac_next
    mov rsi, [rbx + 8]
    test rsi, rsi
    jz .Lmac_public
    test r14, r14
    jz .Lmac_next
    test r15d, r15d
    jnz .Lmac_next
    mov rdi, r14
    call post_is_unlocked
    mov r15d, eax
.Lmac_next:
    mov rbx, [rbx]
    jmp .Lmac_find
.Lmac_author:
    test r15d, r15d
    jnz .Lmac_private
    xor eax, eax
    test r14, r14
    jz .Lmac_ret
    mov rdi, r14
    call studio_is_authed
    test eax, eax
    jz .Lmac_ret
.Lmac_private:
    mov eax, 2
    jmp .Lmac_ret
.Lmac_public:
    mov eax, 1
    jmp .Lmac_ret
.Lmac_error:
    mov rax, -5
.Lmac_ret:
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    ret
