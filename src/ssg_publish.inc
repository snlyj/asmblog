# Build generations below one locked parent. All rename operations use the same
# parent fd, so outputs on a different mount from the site are supported.
.equ SSG_RENAMEAT2,   316
.equ SSG_FLOCK,       73
.equ SSG_AT_REMOVEDIR, 0x200
.equ SSG_O_DIR,       O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW

.bss
.align 8
publish_parent: .skip 8
publish_stage_fd: .skip 8
publish_leaf: .skip 8
publish_path: .skip 4096
publish_stage: .skip 64
publish_root: .skip 64
.section .rodata
ssg_stage_prefix: .ascii ".asmblog-stage-"
.equ ssg_stage_prefix_len, . - ssg_stage_prefix
ssg_proc_prefix: .ascii "/proc/self/fd/"
.equ ssg_proc_prefix_len, . - ssg_proc_prefix
ssg_marker: .asciz ".asmblog-generated-v1"
ssg_dot: .asciz "."
ssg_slash: .asciz "/"
ssg_git: .asciz ".git"
ssg_legacy_index: .asciz "index.html"
ssg_legacy_search: .asciz "search-index.json"
ssg_legacy_map: .asciz "sitemap.xml"
ssg_kept: .asciz "[asmblog] previous unmarked export preserved beside the output as "
ssg_cleanup_failed: .asciz "[asmblog] could not fully clean up staging directory "
ssg_nl: .asciz "\n"

.text
# publish_prepare(path, len) -> 0 or negative errno
publish_prepare:
    push rbx
    push r12
    sub rsp, 32                    # sbuf and random suffix
    test rsi, rsi
    jz .Lpub_invalid
    cmp rsi, 4095
    ja .Lpub_invalid
    mov r12, rsi
    mov rdx, rsi
    mov rsi, rdi
    lea rdi, [rip + publish_path]
    call xmemcpy
    lea rbx, [rip + publish_path]
.Lpub_trim:
    cmp byte ptr [rbx + r12 - 1], '/'
    jne .Lpub_split
    dec r12
    jz .Lpub_invalid
    jmp .Lpub_trim
.Lpub_split:
    mov byte ptr [rbx + r12], 0
    mov rcx, r12
    lea rsi, [rip + ssg_dot]
.Lpub_find_slash:
    test rcx, rcx
    jz .Lpub_leaf
    dec rcx
    cmp byte ptr [rbx + rcx], '/'
    jne .Lpub_find_slash
    mov byte ptr [rbx + rcx], 0
    mov rsi, rbx
    test rcx, rcx
    jnz .Lpub_parent_found
    lea rsi, [rip + ssg_slash]
.Lpub_parent_found:
    inc rcx
.Lpub_leaf:
    add rbx, rcx
    mov [rip + publish_leaf], rbx
    cmp byte ptr [rbx], '.'
    jne .Lpub_open_parent
    cmp byte ptr [rbx + 1], 0
    je .Lpub_invalid
    cmp word ptr [rbx + 1], '.'
    je .Lpub_invalid
.Lpub_open_parent:
    mov rdi, AT_FDCWD
    mov edx, O_RDONLY | O_DIRECTORY | O_CLOEXEC
    call sys_openat
    test rax, rax
    js .Lpub_pre_ret
    mov [rip + publish_parent], rax
.Lpub_lock:
    mov rdi, [rip + publish_parent]
    mov esi, 2                     # LOCK_EX; released on process exit
    mov eax, SSG_FLOCK
    syscall
    cmp rax, -EINTR
    je .Lpub_lock
    test rax, rax
    js .Lpub_pre_ret
.Lpub_random:
    lea rdi, [rsp + 24]
    mov esi, 8
    xor edx, edx
    call sys_getrandom
    cmp rax, -EINTR
    je .Lpub_random
    cmp rax, 8
    jne .Lpub_invalid
    mov rdi, rsp
    lea rsi, [rip + publish_stage]
    mov edx, 63
    call sb_init
    mov rdi, rsp
    lea rsi, [rip + ssg_stage_prefix]
    mov edx, ssg_stage_prefix_len
    call sb_mem
    mov rdi, rsp
    mov rsi, [rsp + 24]
    call sb_uint
    mov rdi, rsp
    xor esi, esi
    call sb_byte
    mov rdi, [rip + publish_parent]
    lea rsi, [rip + publish_stage]
    mov edx, 0700
    mov eax, SYS_mkdirat
    syscall
    cmp rax, -17                   # a leftover generation never blocks retry
    je .Lpub_random
    test rax, rax
    js .Lpub_pre_ret
    mov rdi, [rip + publish_parent]
    lea rsi, [rip + publish_stage]
    mov edx, SSG_O_DIR
    call sys_openat
    test rax, rax
    js .Lpub_prepare_failed
    mov [rip + publish_stage_fd], rax
    mov rdi, rax
    lea rsi, [rip + ssg_marker]
    mov edx, O_WRONLY | O_CREAT | 0x80 | O_NOFOLLOW | O_CLOEXEC
    mov ecx, 0644
    call sys_openat
    test rax, rax
    js .Lpub_prepare_failed
    mov rdi, rax
    call sys_close
    test rax, rax
    js .Lpub_prepare_failed

    # Short fd-relative path for the existing generator's string buffers.
    mov rdi, rsp
    lea rsi, [rip + publish_root]
    mov edx, 63
    call sb_init
    mov rdi, rsp
    lea rsi, [rip + ssg_proc_prefix]
    mov edx, ssg_proc_prefix_len
    call sb_mem
    mov rdi, rsp
    mov rsi, [rip + publish_stage_fd]
    call sb_uint
    mov rdi, rsp
    xor esi, esi
    call sb_byte
    xor eax, eax
    jmp .Lpub_pre_ret
.Lpub_prepare_failed:
    call publish_cleanup
.Lpub_invalid:
    mov rax, -22                   # EINVAL
.Lpub_pre_ret:
    add rsp, 32
    pop r12
    pop rbx
    ret

# Check an entry without following symlinks. Return its file type or errno.
ssg_entry_type:
    sub rsp, STAT_SIZE_STRUCT
    mov rdx, rsp
    mov r10d, 0x100                # AT_SYMLINK_NOFOLLOW
    mov eax, SYS_newfstatat
    syscall
    test rax, rax
    js .Ltype_done
    mov eax, [rsp + STAT_MODE]
    and eax, S_IFMT
.Ltype_done:
    add rsp, STAT_SIZE_STRUCT
    ret

publish_commit:
    push rbx
    push r12
    sub rsp, STAT_SIZE_STRUCT
    mov rdi, [rip + publish_parent]
    mov rsi, [rip + publish_leaf]
    mov edx, SSG_O_DIR
    call sys_openat
    cmp rax, -2
    je .Lpub_new
    test rax, rax
    js .Lpub_commit_ret
    mov rbx, rax                   # previous output
    mov rdi, rbx
    mov rsi, rsp
    call sys_fstat
    test rax, rax
    js .Lpub_commit_ret
    mov esi, [rsp + STAT_MODE]
    and esi, 0777
    mov rdi, [rip + publish_stage_fd]
    mov eax, 91                    # fchmod
    syscall
    test rax, rax
    js .Lpub_commit_ret

    # An accidental output path must never replace a repository or site root.
    mov rdi, rbx
    lea rsi, [rip + ssg_git]
    call ssg_entry_type
    cmp rax, -2
    jne .Lpub_unsuitable
    mov rdi, rbx
    lea rsi, [rip + f_cfg]
    call ssg_entry_type
    cmp rax, -2
    jne .Lpub_unsuitable
    xor r12d, r12d                 # set only for a recognized, legacy export
    mov rdi, rbx
    lea rsi, [rip + ssg_marker]
    call ssg_entry_type
    cmp eax, S_IFREG
    je .Lpub_exchange
    mov rdi, rbx
    lea rsi, [rip + ssg_legacy_index]
    call ssg_entry_type
    cmp eax, S_IFREG
    jne .Lpub_empty_only
    mov rdi, rbx
    lea rsi, [rip + ssg_legacy_search]
    call ssg_entry_type
    cmp eax, S_IFREG
    jne .Lpub_empty_only
    mov rdi, rbx
    lea rsi, [rip + ssg_legacy_map]
    call ssg_entry_type
    cmp eax, S_IFREG
    jne .Lpub_empty_only
    mov r12d, 1
.Lpub_exchange:
    mov r8d, 2                     # RENAME_EXCHANGE, no missing-directory window
    call ssg_rename
    test rax, rax
    js .Lpub_commit_ret
    test r12d, r12d
    jnz .Lpub_keep_legacy
    call publish_cleanup
    xor eax, eax                   # generation already published
    jmp .Lpub_commit_ret
.Lpub_keep_legacy:
    lea rdi, [rip + ssg_kept]
    call ssg_log_stage
    xor eax, eax
    jmp .Lpub_commit_ret
.Lpub_empty_only:
    # Ordinary rename only replaces an empty directory. Unknown populated
    # directories remain intact even when selected by mistake.
    xor r8d, r8d
    call ssg_rename
    jmp .Lpub_commit_ret
.Lpub_new:
    xor edi, edi
    mov eax, 95                    # umask(0), then restore the original mask
    syscall
    mov ebx, eax
    mov edi, eax
    mov eax, 95
    syscall
    not ebx
    and ebx, 0755
    mov esi, ebx
    mov rdi, [rip + publish_stage_fd]
    mov eax, 91
    syscall
    test rax, rax
    js .Lpub_commit_ret
    mov r8d, 1                     # RENAME_NOREPLACE
    call ssg_rename
    jmp .Lpub_commit_ret
.Lpub_unsuitable:
    mov rax, -22
.Lpub_commit_ret:
    add rsp, STAT_SIZE_STRUCT
    pop r12
    pop rbx
    ret

ssg_rename:
    mov rdi, [rip + publish_parent]
    lea rsi, [rip + publish_stage]
    mov rdx, rdi
    mov r10, [rip + publish_leaf]
    mov eax, SSG_RENAMEAT2
    syscall
    ret

ssg_log_stage:
    call log_cstr
    lea rdi, [rip + publish_stage]
    call log_cstr
    lea rdi, [rip + ssg_nl]
    jmp log_cstr

publish_cleanup:
    mov rdi, [rip + publish_parent]
    lea rsi, [rip + publish_stage]
    mov edx, 32                    # generated trees are shallow
    call ssg_remove_tree
    test rax, rax
    jns .Lclean_done
    lea rdi, [rip + ssg_cleanup_failed]
    jmp ssg_log_stage
.Lclean_done:
    ret

# Remove our stage (or an older, marked generation). Open descendants by fd
# without following links or crossing mount points, including bind mounts.
ssg_remove_tree:
    push rbx
    push r12
    push r13
    push r14
    push r15
    sub rsp, 4152                  # dirents, open_how, parent/name, depth
    mov [rsp + 4120], rdi
    mov [rsp + 4128], rsi
    mov [rsp + 4136], rdx
    test edx, edx
    jz .Lrm_depth
    mov qword ptr [rsp + 4096], SSG_O_DIR
    mov qword ptr [rsp + 4104], 0
    mov qword ptr [rsp + 4112], 1  # RESOLVE_NO_XDEV
    lea rdx, [rsp + 4096]
    mov r10d, 24
    mov eax, 437                   # openat2
    syscall
    test rax, rax
    js .Lrm_ret
    mov r12, rax
.Lrm_read:
    mov rdi, r12
    mov rsi, rsp
    mov edx, 4096
    call sys_getdents64
    cmp rax, -EINTR
    je .Lrm_read
    test rax, rax
    js .Lrm_close_error
    jz .Lrm_empty
    mov r13, rax
    xor r14d, r14d
.Lrm_next:
    cmp r14, r13
    jae .Lrm_read
    lea rbx, [rsp + r14]
    movzx eax, word ptr [rbx + 16]
    add r14, rax
    add rbx, 19
    cmp byte ptr [rbx], '.'
    jne .Lrm_unlink
    cmp byte ptr [rbx + 1], 0
    je .Lrm_next
    cmp word ptr [rbx + 1], '.'
    je .Lrm_next
.Lrm_unlink:
    mov rdi, r12
    mov rsi, rbx
    xor edx, edx
    mov eax, SYS_unlinkat
    syscall
    test rax, rax
    jns .Lrm_next
    cmp rax, -21                   # EISDIR
    jne .Lrm_close_error
    mov rdi, r12
    mov rsi, rbx
    mov rdx, [rsp + 4136]
    dec rdx
    call ssg_remove_tree
    test rax, rax
    jns .Lrm_next
.Lrm_close_error:
    mov r15, rax
    mov rdi, r12
    call sys_close
    mov rax, r15
    jmp .Lrm_ret
.Lrm_empty:
    mov rdi, r12
    call sys_close
    mov rdi, [rsp + 4120]
    mov rsi, [rsp + 4128]
    mov edx, SSG_AT_REMOVEDIR
    mov eax, SYS_unlinkat
    syscall
    jmp .Lrm_ret
.Lrm_depth:
    mov rax, -40
.Lrm_ret:
    add rsp, 4152
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    ret
