.include "defs.inc"

# One-Click Full Site Backup (POSIX ustar with pax long paths)
# Pure x86-64 assembly: zero external commands, unlinked temp fd + kernel sendfile zero-copy!
# Archives config.ini, content/posts/*, content/uploads/*, and all JSON/text metadata.

.section .bss
.align 8
tar_hdr:        .skip 512
tar_zero_blk:   .skip 1024
tar_buf:        .skip 65536
tar_dents:      .skip 16384
tar_src_path:   .skip 512
tar_arc_path:   .skip 512

.section .rodata
bk_encrypted_dir: .asciz "/run/asmblog-encrypted-backup"
bk_encrypted_file: .asciz "latest.tar.gz.cms"
bk_d_content:   .asciz "content"
bk_tmp_file:    .asciz "content/.backup.tar.tmp"
bk_def_cfg:     .asciz "config.ini"
bk_f_cats:      .asciz "content/categories.txt"
bk_f_gal:       .asciz "content/gallery.json"
bk_f_bgm:       .asciz "content/bgm.json"
bk_f_stats:     .asciz "content/stats.txt"
bk_d_posts:     .asciz "content/posts"
bk_d_uploads:   .asciz "content/uploads"

bk_disk_posts:  .ascii "content/posts/"
.equ bk_disk_posts_len, . - bk_disk_posts
bk_disk_up:     .ascii "content/uploads/"
.equ bk_disk_up_len, . - bk_disk_up

bk_arc_cfg:     .ascii "asmblog-backup/config.ini"
.equ bk_arc_cfg_len, . - bk_arc_cfg
bk_arc_cats:    .ascii "asmblog-backup/content/categories.txt"
.equ bk_arc_cats_len, . - bk_arc_cats
bk_arc_gal:     .ascii "asmblog-backup/content/gallery.json"
.equ bk_arc_gal_len, . - bk_arc_gal
bk_arc_bgm:     .ascii "asmblog-backup/content/bgm.json"
.equ bk_arc_bgm_len, . - bk_arc_bgm
bk_arc_stats:   .ascii "asmblog-backup/content/stats.txt"
.equ bk_arc_stats_len, . - bk_arc_stats
bk_arc_posts:   .ascii "asmblog-backup/content/posts/"
.equ bk_arc_posts_len, . - bk_arc_posts
bk_arc_up:      .ascii "asmblog-backup/content/uploads/"
.equ bk_arc_up_len, . - bk_arc_up

tar_mode_s:     .ascii "0000644"
tar_zero7_s:    .ascii "0000000"
tar_ustar_s:    .ascii "ustar"
tar_pax_name:   .ascii "PaxHeaders/entry"
.equ tar_pax_name_len, . - tar_pax_name
tar_pax_key:    .ascii " path="
tar_pax_entry:  .ascii "PaxEntry"

ct_tar:         .asciz "application/x-tar"
hdr_tar_dl:     .asciz "\r\nCache-Control: no-store\r\nContent-Disposition: attachment; filename=\"asmblog-backup.tar\""
ct_cms:         .asciz "application/pkcs7-mime"
hdr_cms_dl:     .asciz "\r\nCache-Control: no-store\r\nContent-Disposition: attachment; filename=\"asmblog-backup.tar.gz.cms\""
j_bk_unauth:    .ascii "{\"error\":\"unauthorized\"}"
.equ j_bk_unauth_len, . - j_bk_unauth
j_bk_err:       .ascii "{\"error\":\"backup generation failed\"}"
.equ j_bk_err_len, . - j_bk_err

.section .text

# tar_put_octal(rdi=dst, rsi=val, rdx=num_digits) -> writes zero-padded octal + NUL
tar_put_octal:
    mov byte ptr [rdi + rdx], 0
    mov rcx, rdx
.Ltpo_loop:
    test rcx, rcx
    jz .Ltpo_done
    dec rcx
    mov eax, esi
    and eax, 7
    add al, '0'
    mov [rdi + rcx], al
    shr rsi, 3
    jmp .Ltpo_loop
.Ltpo_done:
    ret

# Emit a ustar header whose name and prefix fields have already been filled in.
# rdi=out_fd, rsi=size, rdx=mtime, ecx=typeflag. Returns write_all status.
tar_write_header:
    push rbx
    push r12
    push r13
    push r14
    sub rsp, 8
    mov r12, rdi
    mov r13, rsi
    mov r14, rdx
    mov ebx, ecx
    lea rdi, [rip + tar_hdr + 100]; lea rsi, [rip + tar_mode_s];  mov edx, 7; call xmemcpy
    lea rdi, [rip + tar_hdr + 108]; lea rsi, [rip + tar_zero7_s]; mov edx, 7; call xmemcpy
    lea rdi, [rip + tar_hdr + 116]; lea rsi, [rip + tar_zero7_s]; mov edx, 7; call xmemcpy
    lea rdi, [rip + tar_hdr + 124]; mov rsi, r13; mov edx, 11; call tar_put_octal
    lea rdi, [rip + tar_hdr + 136]; mov rsi, r14; mov edx, 11; call tar_put_octal
    lea rdi, [rip + tar_hdr + 148]; mov esi, ' '; mov edx, 8; call xmemset
    mov byte ptr [rip + tar_hdr + 156], bl
    lea rdi, [rip + tar_hdr + 257]; lea rsi, [rip + tar_ustar_s]; mov edx, 5; call xmemcpy
    mov word ptr [rip + tar_hdr + 263], 0x3030

    xor esi, esi
    xor ecx, ecx
    lea rdi, [rip + tar_hdr]
.Ltwh_checksum:
    movzx edx, byte ptr [rdi + rcx]
    add esi, edx
    inc ecx
    cmp ecx, 512
    jb .Ltwh_checksum
    add rdi, 148
    mov edx, 6
    call tar_put_octal
    mov byte ptr [rip + tar_hdr + 155], ' '
    mov rdi, r12
    lea rsi, [rip + tar_hdr]
    mov edx, 512
    call write_all
    add rsp, 8
    pop r14
    pop r13
    pop r12
    pop rbx
    ret

# tar_add_file(rdi=out_fd, rsi=src_cstr, rdx=arc_ptr, rcx=arc_len, r8=&total_written) -> rax=0 ok, <0 write_err
tar_add_file:
    push rbp
    mov rbp, rsp
    push rbx
    push r12
    push r13
    push r14
    push r15
    # 6 pushes + ret = 56; +184 = 240 (16B aligned)
    # [0..143]=stat, [144]=in_fd, [152]=file_size, [160]=rem, [168]=total_ptr
    sub rsp, 184
    mov r12, rdi          # out_fd
    mov r13, rdx          # arc_ptr
    mov r14, rcx          # arc_len
    mov [rsp + 168], r8   # &total_written

    test r14, r14
    jz .Ltaf_invalid
    cmp r14, 500          # path plus its PAX record fits a 512-byte block
    ja .Ltaf_invalid

    # Open source file safely (no symlink following)
    mov rdi, AT_FDCWD
    # rsi already = src_cstr
    mov edx, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC
    xor ecx, ecx
    call sys_openat
    test rax, rax
    js .Ltaf_ret
    mov [rsp + 144], rax

    mov rdi, rax
    mov rsi, rsp
    call sys_fstat
    test rax, rax
    js .Ltaf_close_err

    mov eax, [rsp + STAT_MODE]
    and eax, S_IFMT
    cmp eax, S_IFREG
    jne .Ltaf_close_err

    mov rax, [rsp + STAT_SIZE]
    mov [rsp + 152], rax
    mov [rsp + 160], rax
    shr rax, 33           # ustar size field holds 11 octal digits
    jnz .Ltaf_close_err

    # ustar permits all 100 name bytes and 155 prefix bytes without a terminating NUL.
    lea rdi, [rip + tar_hdr]
    xor esi, esi
    mov edx, 512
    call xmemset

    cmp r14, 100
    jbe .Ltaf_short_name
    mov rcx, r14
.Ltaf_find_sl:
    dec rcx
    js .Ltaf_pax
    cmp byte ptr [r13 + rcx], '/'
    jne .Ltaf_find_sl
    test rcx, rcx
    jz .Ltaf_pax
    cmp rcx, 155
    ja .Ltaf_pax
    mov rbx, r14
    sub rbx, rcx
    dec rbx
    test rbx, rbx
    jz .Ltaf_close_err
    cmp rbx, 100
    ja .Ltaf_pax
    push rcx
    push rbx
    lea rdi, [rip + tar_hdr + 345]
    mov rsi, r13
    mov rdx, rcx
    call xmemcpy
    pop rbx
    pop rcx
    lea rdi, [rip + tar_hdr]
    lea rsi, [r13 + rcx + 1]
    mov rdx, rbx
    call xmemcpy
    jmp .Ltaf_name_done

.Ltaf_pax:
    # "NNN path=<path>\n" overrides the following member name in POSIX pax.
    # All paths reaching here are 101..500 bytes, so the length always has three digits.
    lea rdi, [rip + tar_hdr]; lea rsi, [rip + tar_pax_name]; mov edx, tar_pax_name_len; call xmemcpy
    mov rdi, r12
    lea rsi, [r14 + 10]
    mov rdx, [rsp + STAT_MTIME]
    mov ecx, 'x'
    call tar_write_header
    test rax, rax
    js .Ltaf_close_err
    lea rdi, [rip + tar_buf]; xor esi, esi; mov edx, 512; call xmemset
    sub rsp, 32
    mov rdi, rsp; lea rsi, [rip + tar_buf]; mov edx, 512; call sb_init
    mov rdi, rsp; lea rsi, [r14 + 10]; call sb_uint
    mov rdi, rsp; lea rsi, [rip + tar_pax_key]; mov edx, 6; call sb_mem
    mov rdi, rsp; mov rsi, r13; mov rdx, r14; call sb_mem
    mov rdi, rsp; mov esi, 10; call sb_byte
    add rsp, 32
    mov rdi, r12; lea rsi, [rip + tar_buf]; mov edx, 512; call write_all
    test rax, rax
    js .Ltaf_close_err
    mov r8, [rsp + 168]
    add qword ptr [r8], 1024
    lea rdi, [rip + tar_hdr]; xor esi, esi; mov edx, 512; call xmemset
    lea rdi, [rip + tar_hdr]; lea rsi, [rip + tar_pax_entry]; mov edx, 8; call xmemcpy
    jmp .Ltaf_name_done

.Ltaf_short_name:
    lea rdi, [rip + tar_hdr]
    mov rsi, r13
    mov rdx, r14
    call xmemcpy
.Ltaf_name_done:
    mov rdi, r12
    mov rsi, [rsp + 152]
    mov rdx, [rsp + STAT_MTIME]
    mov ecx, '0'
    call tar_write_header
    test rax, rax
    js .Ltaf_close_err
    mov r8, [rsp + 168]
    add qword ptr [r8], 512

    # Stream exact st_size bytes into archive
.Ltaf_copy:
    mov r15, [rsp + 160]
    test r15, r15
    jz .Ltaf_pad
    cmp r15, 65536
    jbe .Ltaf_read
    mov r15, 65536
.Ltaf_read:
    mov rdi, [rsp + 144]
    lea rsi, [rip + tar_buf]
    mov rdx, r15
    call sys_read
    cmp rax, -EINTR
    je .Ltaf_read
    test rax, rax
    js .Ltaf_close_err
    jz .Ltaf_close_err        # short read: never publish a zero-filled stand-in
    mov rbx, rax
    mov rdi, r12
    lea rsi, [rip + tar_buf]
    mov rdx, rbx
    call write_all
    test rax, rax
    js .Ltaf_close_err
    sub [rsp + 160], rbx
    mov r8, [rsp + 168]
    add [r8], rbx
    jmp .Ltaf_copy

.Ltaf_pad:
    # Reject a source modified during the copy (size, mtime seconds and nanoseconds).
    mov rbx, [rsp + STAT_MTIME]
    mov r15, [rsp + STAT_MTIME + 8]
    mov rdi, [rsp + 144]
    mov rsi, rsp
    call sys_fstat
    test rax, rax
    js .Ltaf_close_err
    cmp rbx, [rsp + STAT_MTIME]
    jne .Ltaf_close_err
    cmp r15, [rsp + STAT_MTIME + 8]
    jne .Ltaf_close_err
    mov rax, [rsp + 152]
    cmp rax, [rsp + STAT_SIZE]
    jne .Ltaf_close_err
    and rax, 511
    jz .Ltaf_close_ok
    mov rbx, 512
    sub rbx, rax
    mov rdi, r12
    lea rsi, [rip + tar_zero_blk]
    mov rdx, rbx
    call write_all
    test rax, rax
    js .Ltaf_close_err
    mov r8, [rsp + 168]
    add [r8], rbx

.Ltaf_close_ok:
    mov rdi, [rsp + 144]
    call sys_close
    jmp .Ltaf_ret

.Ltaf_close_err:
    mov rdi, [rsp + 144]
    call sys_close
.Ltaf_invalid:
    mov rax, -1

.Ltaf_ret:
    add rsp, 184
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    pop rbp
    ret

# A missing optional metadata file is expected on a newly initialized site.
tar_add_optional_file:
    sub rsp, 8
    call tar_add_file
    add rsp, 8
    cmp rax, -2                  # ENOENT while opening the source
    jne .Ltao_ret
    xor eax, eax
.Ltao_ret:
    ret

# tar_add_dir(rdi=out_fd, rsi=dir_cstr, rdx=disk_pre_ptr, rcx=disk_pre_len, r8=arc_pre_ptr, r9=arc_pre_len, [rbp+16]=&total_written)
tar_add_dir:
    push rbp
    mov rbp, rsp
    push rbx
    push r12
    push r13
    push r14
    push r15
    # [0..23]=sb_src, [24..47]=sb_arc, [48]=dir_fd, [56]=dents_bytes, [64]=dents_off,
    # [72]=disk_pre_ptr, [80]=disk_pre_len, [88]=arc_pre_ptr, [96]=arc_pre_len,
    # [104..119]=starting directory mtime.
    sub rsp, 120
    mov r12, rdi          # out_fd
    mov [rsp + 72], rdx
    mov [rsp + 80], rcx
    mov [rsp + 88], r8
    mov [rsp + 96], r9

    mov rdi, AT_FDCWD
    # rsi = dir_cstr
    mov edx, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
    xor ecx, ecx
    call sys_openat
    test rax, rax
    js .Ltad_ret
    mov [rsp + 48], rax
    mov rdi, rax
    lea rsi, [rip + tar_buf]
    call sys_fstat
    test rax, rax
    js .Ltad_close_err
    mov rax, [rip + tar_buf + STAT_MTIME]
    mov [rsp + 104], rax
    mov rax, [rip + tar_buf + STAT_MTIME + 8]
    mov [rsp + 112], rax

.Ltad_dents:
    mov rdi, [rsp + 48]
    lea rsi, [rip + tar_dents]
    mov edx, 16384
    call sys_getdents64
    cmp rax, -EINTR
    je .Ltad_dents
    test rax, rax
    js .Ltad_close_err
    jz .Ltad_close_ok
    mov [rsp + 56], rax
    mov qword ptr [rsp + 64], 0

.Ltad_entry:
    mov rax, [rsp + 64]
    cmp rax, [rsp + 56]
    jae .Ltad_dents
    lea r13, [rip + tar_dents]
    add r13, rax
    movzx ecx, word ptr [r13 + 16]
    add [rsp + 64], rcx
    lea r14, [r13 + 19]               # d_name
    # Skip hidden files (., .., .gitkeep, .part, .tmp)
    cmp byte ptr [r14], '.'
    je .Ltad_entry
    mov rdi, r14
    call xstrlen
    test rax, rax
    jz .Ltad_entry
    mov r15, rax                      # name_len

    # Build disk source path
    lea rdi, [rsp + 0]; lea rsi, [rip + tar_src_path]; mov edx, 511; call sb_init
    lea rdi, [rsp + 0]; mov rsi, [rsp + 72]; mov rdx, [rsp + 80]; call sb_mem
    lea rdi, [rsp + 0]; mov rsi, r14; mov rdx, r15; call sb_mem
    lea rdi, [rsp + 0]; xor esi, esi; call sb_byte

    # Build archive path
    lea rdi, [rsp + 24]; lea rsi, [rip + tar_arc_path]; mov edx, 511; call sb_init
    lea rdi, [rsp + 24]; mov rsi, [rsp + 88]; mov rdx, [rsp + 96]; call sb_mem
    lea rdi, [rsp + 24]; mov rsi, r14; mov rdx, r15; call sb_mem

    mov rdi, r12
    lea rsi, [rip + tar_src_path]
    lea rdx, [rip + tar_arc_path]
    mov rcx, [rsp + 24 + SB_LEN]
    mov r8, [rbp + 16]
    call tar_add_file
    test rax, rax
    js .Ltad_close_err
    jmp .Ltad_entry

.Ltad_close_ok:
    # Every visible entry was archived; reject a directory listing changed during enumeration.
    mov rdi, [rsp + 48]
    lea rsi, [rip + tar_buf]
    call sys_fstat
    test rax, rax
    js .Ltad_close_err
    mov rax, [rip + tar_buf + STAT_MTIME]
    cmp rax, [rsp + 104]
    jne .Ltad_close_err
    mov rax, [rip + tar_buf + STAT_MTIME + 8]
    cmp rax, [rsp + 112]
    jne .Ltad_close_err
    mov rdi, [rsp + 48]
    call sys_close
    jmp .Ltad_ret

.Ltad_close_err:
    mov rdi, [rsp + 48]
    call sys_close
    mov rax, -1

.Ltad_ret:
    add rsp, 120
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    pop rbp
    ret

# GET /api/studio/backup -> authenticated snapshot download via sendfile.
.globl handle_studio_backup
handle_studio_backup:
    push rbp
    mov rbp, rsp
    push rbx
    push r12
    push r13
    push r14
    push r15
    # 6 pushes + ret = 56; +24 = 80 (16B aligned); [rsp+0]=total_written, [rsp+8]=out_fd
    sub rsp, 24
    mov r12, rdi          # conn
    mov r13, rsi          # &req

    mov rdi, r13
    call studio_is_authed
    test eax, eax
    jnz .Lhsb_open
    mov rdi, r12; lea rsi, [rip + st_401]; lea rdx, [rip + j_bk_unauth]; mov ecx, j_bk_unauth_len; xor r8d, r8d
    call studio_send_json
    jmp .Lhsb_ret

.Lhsb_open:
    # A missing publisher is an error unless this is an explicit development run.
    mov rdi, AT_FDCWD
    lea rsi, [rip + bk_encrypted_dir]
    mov edx, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
    xor ecx, ecx
    call sys_openat
    cmp rax, -2                    # ENOENT
    jne .Lhsb_encrypted
    call dev_plaintext_backup
    test eax, eax
    jnz .Lhsb_legacy
    jmp .Lhsb_err
.Lhsb_encrypted:
    test rax, rax
    js .Lhsb_err
    mov rbx, rax
    mov rdi, rbx
    lea rsi, [rip + bk_encrypted_file]
    mov edx, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC
    xor ecx, ecx
    call sys_openat
    mov r14, rax
    mov rdi, rbx
    call sys_close
    test r14, r14
    js .Lhsb_err
    mov rdi, r14
    lea rsi, [rip + tar_buf]
    call sys_fstat
    test rax, rax
    js .Lhsb_close_err
    mov eax, [rip + tar_buf + STAT_MODE]
    and eax, S_IFMT
    cmp eax, S_IFREG
    jne .Lhsb_close_err
    mov r15, [rip + tar_buf + STAT_SIZE]
    test r15, r15
    jle .Lhsb_close_err
    lea rdx, [rip + ct_cms]
    lea r9, [rip + hdr_cms_dl]
    jmp .Lhsb_send

.Lhsb_legacy:
    call stats_flush_dirty
    test rax, rax
    js .Lhsb_err
    lea rdi, [rip + bk_d_content]; mov esi, 0755; call sys_mkdir
    # On Linux filesystems with O_TMPFILE the archive never has a name to clean up.
    mov rdi, AT_FDCWD
    lea rsi, [rip + bk_d_content]
    mov edx, O_RDWR | 0x410000 | O_CLOEXEC
    mov ecx, 0600
    call sys_openat
    test rax, rax
    jns .Lhsb_ready
    cmp rax, -95                   # EOPNOTSUPP
    je .Lhsb_named_temp
    cmp rax, -22                   # EINVAL on older filesystems
    je .Lhsb_named_temp
    cmp rax, -21                   # EISDIR on older kernels
    jne .Lhsb_err
.Lhsb_named_temp:
    mov rdi, AT_FDCWD
    lea rsi, [rip + bk_tmp_file]
    mov edx, O_RDWR | O_CREAT | 0x80 | O_NOFOLLOW | O_CLOEXEC   # O_EXCL
    mov ecx, 0600
    call sys_openat
    test rax, rax
    js .Lhsb_err
    mov r14, rax
    lea rdi, [rip + bk_tmp_file]
    call sys_unlink
    test rax, rax
    js .Lhsb_close_err
    mov rax, r14
.Lhsb_ready:
    mov r14, rax
    mov qword ptr [rsp + 0], 0

    # 1) Live config.ini
    lea rsi, [rip + g_cfg_path]
    cmp qword ptr [rip + g_cfg_path_len], 0
    jne .Lhsb_cfg_go
    lea rsi, [rip + bk_def_cfg]
.Lhsb_cfg_go:
    mov rdi, r14; lea rdx, [rip + bk_arc_cfg]; mov ecx, bk_arc_cfg_len; mov r8, rsp; call tar_add_file
    test rax, rax; js .Lhsb_close_err

    # 2) Site metadata files (optional: skipped automatically if absent)
    mov rdi, r14; lea rsi, [rip + bk_f_cats];  lea rdx, [rip + bk_arc_cats];  mov ecx, bk_arc_cats_len;  mov r8, rsp; call tar_add_optional_file
    test rax, rax; js .Lhsb_close_err
    mov rdi, r14; lea rsi, [rip + bk_f_gal];   lea rdx, [rip + bk_arc_gal];   mov ecx, bk_arc_gal_len;   mov r8, rsp; call tar_add_optional_file
    test rax, rax; js .Lhsb_close_err
    mov rdi, r14; lea rsi, [rip + bk_f_bgm];   lea rdx, [rip + bk_arc_bgm];   mov ecx, bk_arc_bgm_len;   mov r8, rsp; call tar_add_optional_file
    test rax, rax; js .Lhsb_close_err
    mov rdi, r14; lea rsi, [rip + bk_f_stats]; lea rdx, [rip + bk_arc_stats]; mov ecx, bk_arc_stats_len; mov r8, rsp; call tar_add_optional_file
    test rax, rax; js .Lhsb_close_err

    # 3) All posts (including drafts!) & uploaded media
    # Pass &total_written as 7th arg on stack (keep 16B stack alignment with dummy push!)
    sub rsp, 16
    lea rax, [rsp + 16]
    mov [rsp + 0], rax
    mov rdi, r14; lea rsi, [rip + bk_d_posts]; lea rdx, [rip + bk_disk_posts]; mov ecx, bk_disk_posts_len
    lea r8, [rip + bk_arc_posts]; mov r9d, bk_arc_posts_len
    call tar_add_dir
    add rsp, 16
    test rax, rax; js .Lhsb_close_err

    sub rsp, 16
    lea rax, [rsp + 16]
    mov [rsp + 0], rax
    mov rdi, r14; lea rsi, [rip + bk_d_uploads]; lea rdx, [rip + bk_disk_up]; mov ecx, bk_disk_up_len
    lea r8, [rip + bk_arc_up]; mov r9d, bk_arc_up_len
    call tar_add_dir
    add rsp, 16
    cmp rax, -2              # uploads is created lazily on the first upload
    je .Lhsb_end_archive
    test rax, rax; js .Lhsb_close_err

    # 4) POSIX tar EOF: two 512-byte zero blocks (1024 bytes)
.Lhsb_end_archive:
    mov rdi, r14
    lea rsi, [rip + tar_zero_blk]
    mov edx, 1024
    call write_all
    test rax, rax
    js .Lhsb_close_err
    add qword ptr [rsp + 0], 1024
    # Verify the actual output (includes PAX headers and padding) before sending HTTP 200.
    mov rdi, r14
    lea rsi, [rip + tar_buf]
    call sys_fstat
    test rax, rax
    js .Lhsb_close_err
    mov rax, [rip + tar_buf + STAT_SIZE]
    cmp rax, [rsp + 0]
    jne .Lhsb_close_err

    # Both archive formats attach a pinned regular file for non-blocking sendfile.
    mov r15, [rsp + 0]
    lea rdx, [rip + ct_tar]
    lea r9, [rip + hdr_tar_dl]
.Lhsb_send:
    mov rdi, r12
    lea rsi, [rip + st_200]
    xor ecx, ecx
    mov r8, r15
    call http_send_resp

    cmp qword ptr [r12 + CONN_IS_HEAD], 0
    jne .Lhsb_close_ok
    mov [r12 + CONN_FILE_FD], r14
    mov qword ptr [r12 + CONN_FILE_OFF], 0
    mov [r12 + CONN_FILE_REM], r15
    jmp .Lhsb_ret

.Lhsb_close_ok:
    mov rdi, r14
    call sys_close
    jmp .Lhsb_ret

.Lhsb_close_err:
    mov rdi, r14
    call sys_close
.Lhsb_err:
    mov rdi, r12; lea rsi, [rip + st_500]; lea rdx, [rip + j_bk_err]; mov ecx, j_bk_err_len; xor r8d, r8d
    call studio_send_json

.Lhsb_ret:
    add rsp, 24
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    pop rbp
    ret
