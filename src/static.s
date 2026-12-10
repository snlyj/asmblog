.include "defs.inc"

# Static file server: strict path check + ETag (304) + kernel sendfile zero-copy
.section .rodata
st_dir_prefix:  .ascii "themes/"
.equ st_dir_prefix_len, . - st_dir_prefix
st_dir_mid:     .ascii "/static/"
.equ st_dir_mid_len, . - st_dir_mid
up_dir_prefix:  .ascii "content/uploads/"
.equ up_dir_prefix_len, . - up_dir_prefix
etag_hdr_pre:       .ascii "\r\nAccept-Ranges: bytes\r\nCache-Control: public, max-age=0, must-revalidate\r\nETag: \""
.equ etag_hdr_pre_len, . - etag_hdr_pre
etag_hdr_imm:       .ascii "\r\nAccept-Ranges: bytes\r\nCache-Control: public, max-age=31536000, immutable\r\nETag: \""
.equ etag_hdr_imm_len, . - etag_hdr_imm
media_hdr_private:  .ascii "\r\nAccept-Ranges: bytes\r\nCache-Control: private, no-store\r\nVary: Cookie\r\nETag: \""
.equ media_hdr_private_len, . - media_hdr_private
media_hdr_denied:   .asciz "\r\nCache-Control: private, no-store\r\nVary: Cookie"
.equ media_hdr_denied_len, . - media_hdr_denied - 1
etag_hdr_end:       .ascii "\""
cr_hdr_pre:         .ascii "\r\nContent-Range: bytes "
.equ cr_hdr_pre_len, . - cr_hdr_pre
cr_hdr_416:         .ascii "\r\nContent-Range: bytes */"
.equ cr_hdr_416_len, . - cr_hdr_416
rng_bytes_pre:      .ascii "bytes="

mime_css:       .asciz "text/css; charset=utf-8"
mime_js:        .asciz "application/javascript; charset=utf-8"
mime_svg:       .asciz "image/svg+xml"
mime_png:       .asciz "image/png"
mime_jpg:       .asciz "image/jpeg"
mime_webp:      .asciz "image/webp"
mime_gif:       .asciz "image/gif"
mime_ico:       .asciz "image/x-icon"
mime_woff2:     .asciz "font/woff2"
mime_html:      .asciz "text/html; charset=utf-8"
mime_json:      .asciz "application/json; charset=utf-8"
mime_mp4:       .asciz "video/mp4"
mime_webm:      .asciz "video/webm"
mime_mov:       .asciz "video/quicktime"
mime_ogg:       .asciz "video/ogg"
mime_mp3:       .asciz "audio/mpeg"
mime_m4a:       .asciz "audio/mp4"
mime_flac:      .asciz "audio/flac"
mime_wav:       .asciz "audio/wav"
mime_oga:       .asciz "audio/ogg"
mime_bin:       .asciz "application/octet-stream"

ext_css:   .ascii ".css"
ext_js:    .ascii ".js"
ext_svg:   .ascii ".svg"
ext_png:   .ascii ".png"
ext_jpg:   .ascii ".jpg"
ext_jpeg:  .ascii ".jpeg"
ext_webp:  .ascii ".webp"
ext_gif:   .ascii ".gif"
ext_ico:   .ascii ".ico"
ext_woff2: .ascii ".woff2"
ext_html:  .ascii ".html"
ext_json:  .ascii ".json"
ext_mp4:   .ascii ".mp4"
ext_m4v:   .ascii ".m4v"
ext_webm:  .ascii ".webm"
ext_mov:   .ascii ".mov"
ext_ogg:   .ascii ".ogg"
ext_ogv:   .ascii ".ogv"
ext_mp3:   .ascii ".mp3"
ext_m4a:   .ascii ".m4a"
ext_flac:  .ascii ".flac"
ext_wav:   .ascii ".wav"
ext_oga:   .ascii ".oga"

fav_svg:
    .ascii "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect width=\"64\" height=\"64\" rx=\"14\" fill=\"#0f172a\"/><text x=\"32\" y=\"43\" font-family=\"monospace\" font-size=\"28\" font-weight=\"bold\" fill=\"#38bdf8\" text-anchor=\"middle\">0x</text></svg>"
.equ fav_svg_len, . - fav_svg

msg_forbidden: .asciz "403 Forbidden"
msg_notfound:  .asciz "404 Not Found"
msg_416:       .ascii "416 Range Not Satisfiable"
.equ msg_416_len, . - msg_416

.section .text

# get_favicon_svg() -> rax=ptr, rdx=len (used by handle_favicon & SSG build)
.globl get_favicon_svg
get_favicon_svg:
    lea rax, [rip + fav_svg]
    mov edx, fav_svg_len
    ret

# ends_with_ci(rdi=path, rsi=len, rdx=ext, rcx=ext_len) -> rax=1/0
ends_with_ci:
    cmp rsi, rcx
    jb .Lew_no
    add rdi, rsi
    sub rdi, rcx
    mov rsi, rcx
    jmp xslice_eq_ci
.Lew_no:
    xor eax, eax
    ret

# mime_for_path(rdi=path_ptr, rsi=path_len) -> rax=cstr
mime_for_path:
    push r12
    push r13
    mov r12, rdi
    mov r13, rsi

    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_css];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_css
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_js];    mov ecx, 3; call ends_with_ci
    test eax, eax; jnz .Lm_js
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_svg];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_svg
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_png];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_png
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_jpg];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_jpg
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_jpeg];  mov ecx, 5; call ends_with_ci
    test eax, eax; jnz .Lm_jpg
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_webp];  mov ecx, 5; call ends_with_ci
    test eax, eax; jnz .Lm_webp
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_gif];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_gif
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_ico];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_ico
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_woff2]; mov ecx, 6; call ends_with_ci
    test eax, eax; jnz .Lm_woff2
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_html];  mov ecx, 5; call ends_with_ci
    test eax, eax; jnz .Lm_html
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_json];  mov ecx, 5; call ends_with_ci
    test eax, eax; jnz .Lm_json
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_mp4];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_mp4
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_m4v];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_mp4
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_webm];  mov ecx, 5; call ends_with_ci
    test eax, eax; jnz .Lm_webm
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_mov];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_mov
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_ogg];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_ogg
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_ogv];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_ogg
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_mp3];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_mp3
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_m4a];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_m4a
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_flac];  mov ecx, 5; call ends_with_ci
    test eax, eax; jnz .Lm_flac
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_wav];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_wav
    mov rdi, r12; mov rsi, r13; lea rdx, [rip + ext_oga];   mov ecx, 4; call ends_with_ci
    test eax, eax; jnz .Lm_oga
    lea rax, [rip + mime_bin]; jmp .Lm_ret
.Lm_css:   lea rax, [rip + mime_css];   jmp .Lm_ret
.Lm_js:    lea rax, [rip + mime_js];    jmp .Lm_ret
.Lm_svg:   lea rax, [rip + mime_svg];   jmp .Lm_ret
.Lm_png:   lea rax, [rip + mime_png];   jmp .Lm_ret
.Lm_jpg:   lea rax, [rip + mime_jpg];   jmp .Lm_ret
.Lm_webp:  lea rax, [rip + mime_webp];  jmp .Lm_ret
.Lm_gif:   lea rax, [rip + mime_gif];   jmp .Lm_ret
.Lm_ico:   lea rax, [rip + mime_ico];   jmp .Lm_ret
.Lm_woff2: lea rax, [rip + mime_woff2]; jmp .Lm_ret
.Lm_html:  lea rax, [rip + mime_html];  jmp .Lm_ret
.Lm_json:  lea rax, [rip + mime_json];  jmp .Lm_ret
.Lm_mp4:   lea rax, [rip + mime_mp4];   jmp .Lm_ret
.Lm_webm:  lea rax, [rip + mime_webm];  jmp .Lm_ret
.Lm_mov:   lea rax, [rip + mime_mov];   jmp .Lm_ret
.Lm_ogg:   lea rax, [rip + mime_ogg];   jmp .Lm_ret
.Lm_mp3:   lea rax, [rip + mime_mp3];   jmp .Lm_ret
.Lm_m4a:   lea rax, [rip + mime_m4a];   jmp .Lm_ret
.Lm_flac:  lea rax, [rip + mime_flac];  jmp .Lm_ret
.Lm_wav:   lea rax, [rip + mime_wav];   jmp .Lm_ret
.Lm_oga:   lea rax, [rip + mime_oga]
.Lm_ret:
    pop r13
    pop r12
    ret

# parse_byte_range(rdi=hdr_ptr, rsi=hdr_len, rdx=file_size)
#   -> eax: 0=ignore (serve 200), 1=valid 206 (rdx=start, rcx=end), -1=unsatisfiable (416)
parse_byte_range:
    push rbx
    push r12
    push r13
    push r14
    push r15
    mov r12, rdi
    mov r13, rsi
    mov r14, rdx

    cmp r13, 7
    jb .Lpbr_ignore
    mov rdi, r12; mov esi, 6; lea rdx, [rip + rng_bytes_pre]; mov ecx, 6; call xslice_eq_ci
    test eax, eax
    jz .Lpbr_ignore
    add r12, 6
    sub r13, 6

    # Multi-range (contains ',') -> fall back to full 200 OK
    mov rdi, r12; mov rsi, r13; mov edx, ','; call xmemchr
    cmp rax, -1
    jne .Lpbr_ignore

    # Locate '-'
    mov rdi, r12; mov rsi, r13; mov edx, '-'; call xmemchr
    cmp rax, -1
    je .Lpbr_ignore
    mov r15, rax

    test r14, r14
    jz .Lpbr_416

    test r15, r15
    jnz .Lpbr_has_start

    # Suffix range: bytes=-N
    lea rdi, [r12 + 1]
    lea rsi, [r13 - 1]
    call parse_uint
    test edx, edx
    jz .Lpbr_416
    test rax, rax
    jz .Lpbr_416
    xor edx, edx
    cmp rax, r14
    jae .Lpbr_suf_ok
    mov rdx, r14
    sub rdx, rax
.Lpbr_suf_ok:
    lea rcx, [r14 - 1]
    mov eax, 1
    jmp .Lpbr_ret

.Lpbr_has_start:
    mov rdi, r12
    mov rsi, r15
    call parse_uint
    test edx, edx
    jz .Lpbr_ignore
    mov rbx, rax
    cmp rbx, r14
    jae .Lpbr_416

    lea rcx, [r15 + 1]
    cmp rcx, r13
    jae .Lpbr_open_end

    lea rdi, [r12 + r15 + 1]
    mov rsi, r13
    sub rsi, r15
    dec rsi
    call parse_uint
    test edx, edx
    jz .Lpbr_ignore
    cmp rax, rbx
    jb .Lpbr_416
    lea rcx, [r14 - 1]
    cmp rax, rcx
    jbe .Lpbr_set_end
    mov rax, rcx
.Lpbr_set_end:
    mov rdx, rbx
    mov rcx, rax
    mov eax, 1
    jmp .Lpbr_ret

.Lpbr_open_end:
    mov rdx, rbx
    lea rcx, [r14 - 1]
    mov eax, 1
    jmp .Lpbr_ret

.Lpbr_416:
    mov eax, -1
    jmp .Lpbr_ret
.Lpbr_ignore:
    xor eax, eax
.Lpbr_ret:
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    ret

# handle_favicon(rdi=conn, rsi=&req)
.globl handle_favicon
handle_favicon:
    lea rsi, [rip + st_200]
    lea rdx, [rip + mime_svg]
    lea rcx, [rip + fav_svg]
    mov r8d, fav_svg_len
    xor r9d, r9d
    jmp http_send_resp

# handle_static(rdi=conn, rsi=&req) -> serves themes/<theme>/static/<param>
.globl handle_static
handle_static:
    xor edx, edx          # mode 0 = theme static
    jmp serve_file_common

# handle_upload_file(rdi=conn, rsi=&req) -> serves content/uploads/<param>
.globl handle_upload_file
handle_upload_file:
    mov edx, 1            # mode 1 = uploads; policy may mark it private (mode 2)
    jmp serve_file_common

# Open the validated, mutable content/uploads/... path one component at a time.
# Pin each directory before opening its child. No component may follow a link.
open_upload_path:
    push rbx
    push r12
    push r13
    push r14
    mov rbx, AT_FDCWD
    mov r12, rdi
.Loup_component:
    mov r13, r12
.Loup_scan:
    mov al, [r13]
    test al, al
    jz .Loup_file
    cmp al, '/'
    je .Loup_directory
    inc r13
    jmp .Loup_scan
.Loup_directory:
    cmp r12, r13
    je .Loup_next                  # repeated separator within a validated path
    mov byte ptr [r13], 0
    mov edx, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
    jmp .Loup_open
.Loup_file:
    xor r13d, r13d                 # no next component
    mov edx, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC
.Loup_open:
    mov rdi, rbx
    mov rsi, r12
    xor ecx, ecx
    call sys_openat
    mov r14, rax
    test rbx, rbx
    js .Loup_result
    mov rdi, rbx
    call sys_close
.Loup_result:
    test r14, r14
    js .Loup_return
    test r13, r13
    jz .Loup_return
    mov rbx, r14
.Loup_next:
    lea r12, [r13 + 1]
    jmp .Loup_component
.Loup_return:
    mov rax, r14
    pop r14
    pop r13
    pop r12
    pop rbx
    ret

# serve_file_common(rdi=conn, rsi=&req, edx=mode_0_static_1_upload)
serve_file_common:
    push rbp
    mov rbp, rsp
    push rbx
    push r12
    push r13
    push r14
    push r15
    sub rsp, 1400         # [rsp+1368]=mode, [rsp+1376]=rng_start, [rsp+1384]=rng_len, [rsp+1392]=rng_end

    mov r12, rdi
    mov r13, rsi
    mov [rsp + 1368], rdx

    # URL-decode param first (so %2e%2e traversal is caught!)
    lea rdi, [rsp + 24]
    lea rsi, [rsp + 216]
    mov edx, 319
    call sb_init
    lea rdi, [rsp + 24]
    mov rsi, [r13 + REQ_PARAM_PTR]
    mov rdx, [r13 + REQ_PARAM_LEN]
    call sb_url_decode

    lea rdi, [rsp + 216]
    mov rsi, [rsp + 24 + SB_LEN]
    call is_safe_relpath
    test eax, eax
    jz .Lst_403

    # Build path: mode 0 -> themes/<theme>/static/<relpath>, mode 1 -> content/uploads/<relpath>
    lea rdi, [rsp + 0]
    lea rsi, [rsp + 536]
    mov edx, 511
    call sb_init

    cmp qword ptr [rsp + 1368], 0
    jne .Lst_path_up

    lea rdi, [rsp + 0]
    lea rsi, [rip + st_dir_prefix]
    mov edx, st_dir_prefix_len
    call sb_mem

    lea rdi, [rsp + 0]
    lea rsi, [rip + g_cfg_theme]
    mov rdx, [rip + g_cfg_theme_len]
    call sb_mem

    lea rdi, [rsp + 0]
    lea rsi, [rip + st_dir_mid]
    mov edx, st_dir_mid_len
    call sb_mem
    jmp .Lst_path_rel

.Lst_path_up:
    lea rdi, [rsp + 216]
    mov rsi, [rsp + 24 + SB_LEN]
    mov rdx, r13
    call media_access
    test rax, rax
    jle .Lst_private_404
    mov [rsp + 1368], rax
    lea rdi, [rsp + 0]
    lea rsi, [rip + up_dir_prefix]
    mov edx, up_dir_prefix_len
    call sb_mem

.Lst_path_rel:
    lea rdi, [rsp + 0]
    lea rsi, [rsp + 216]
    mov rdx, [rsp + 24 + SB_LEN]
    call sb_mem

    lea rdi, [rsp + 0]
    xor esi, esi
    call sb_byte

    cmp qword ptr [rsp + 1368], 0
    je .Lst_open_static
    lea rdi, [rsp + 536]
    call open_upload_path
    jmp .Lst_opened
.Lst_open_static:
    mov rdi, AT_FDCWD
    lea rsi, [rsp + 536]
    mov edx, O_RDONLY | O_NOFOLLOW | O_CLOEXEC
    xor ecx, ecx
    call sys_openat
.Lst_opened:
    test rax, rax
    js .Lst_404_check
    mov r14, rax

    # fstat
    mov rdi, r14
    lea rsi, [rsp + 72]
    call sys_fstat
    test rax, rax
    js .Lst_close_404
    mov eax, [rsp + 72 + STAT_MODE]
    and eax, S_IFMT
    cmp eax, S_IFREG
    jne .Lst_close_404

    mov r15, [rsp + 72 + STAT_SIZE]

    # Revalidate public uploads so removal/publication changes take effect.
    lea rdi, [rsp + 48]
    lea rsi, [rsp + 1048]
    mov edx, 287
    call sb_init
    cmp qword ptr [rsp + 1368], 2
    je .Lst_cc_private
    cmp qword ptr [rsp + 1368], 1
    je .Lst_cc_public
    cmp qword ptr [r13 + REQ_QUERY_LEN], 0
    jnz .Lst_cc_imm
.Lst_cc_public:
    lea rdi, [rsp + 48]
    lea rsi, [rip + etag_hdr_pre]
    mov edx, etag_hdr_pre_len
    call sb_mem
    jmp .Lst_cc_done
.Lst_cc_imm:
    lea rdi, [rsp + 48]
    lea rsi, [rip + etag_hdr_imm]
    mov edx, etag_hdr_imm_len
    call sb_mem
    jmp .Lst_cc_done
.Lst_cc_private:
    lea rdi, [rsp + 48]
    lea rsi, [rip + media_hdr_private]
    mov edx, media_hdr_private_len
    call sb_mem
.Lst_cc_done:
    mov rbx, [rsp + 48 + SB_LEN]
    dec rbx
    lea rdi, [rsp + 48]
    mov rsi, r15
    call sb_uint
    lea rdi, [rsp + 48]
    mov esi, '-'
    call sb_byte
    lea rdi, [rsp + 48]
    mov rsi, [rsp + 72 + STAT_MTIME]
    call sb_uint
    lea rdi, [rsp + 48]
    lea rsi, [rip + etag_hdr_end]
    mov edx, 1
    call sb_mem
    lea rdi, [rsp + 48]
    xor esi, esi
    call sb_byte

    # Compare If-None-Match against quoted ETag (RFC 9110 weak comparison)
    cmp qword ptr [rsp + 1368], 2
    je .Lst_send_file
    cmp qword ptr [r13 + REQ_ETAG_PTR], 0
    je .Lst_send_file
    mov rdx, [rsp + 48 + SB_LEN]
    dec rdx
    sub rdx, rbx
    lea rsi, [rsp + 1048 + rbx]
    mov rdi, r13
    call http_inm_match
    test eax, eax
    jz .Lst_send_file

    # 304 Not Modified! (RFC 9110: omit Content-Type & Content-Length)
    mov rdi, r14
    call sys_close
    mov rdi, r12
    lea rsi, [rip + st_304]
    xor edx, edx
    xor ecx, ecx
    xor r8d, r8d
    lea r9, [rsp + 1048]
    call http_send_resp
    jmp .Lst_done

.Lst_send_file:
    lea rdi, [rsp + 216]
    mov rsi, [rsp + 24 + SB_LEN]
    call mime_for_path
    mov rbx, rax

    # Check HTTP Range header for video/media streaming (206 Partial Content / 416)
    cmp qword ptr [r13 + REQ_RANGE_PTR], 0
    je .Lst_send_200
    mov rdi, [r13 + REQ_RANGE_PTR]
    mov rsi, [r13 + REQ_RANGE_LEN]
    mov rdx, r15
    call parse_byte_range
    test eax, eax
    jz .Lst_send_200
    js .Lst_send_416

    # 206 Partial Content: start=rdx, end=rcx
    mov [rsp + 1376], rdx
    mov [rsp + 1392], rcx
    sub rcx, rdx
    inc rcx
    mov [rsp + 1384], rcx

    # Append Content-Range: bytes <start>-<end>/<size> onto extra headers buffer
    dec qword ptr [rsp + 48 + SB_LEN]
    lea rdi, [rsp + 48]; lea rsi, [rip + cr_hdr_pre]; mov edx, cr_hdr_pre_len; call sb_mem
    lea rdi, [rsp + 48]; mov rsi, [rsp + 1376]; call sb_uint
    lea rdi, [rsp + 48]; mov esi, '-'; call sb_byte
    lea rdi, [rsp + 48]; mov rsi, [rsp + 1392]; call sb_uint
    lea rdi, [rsp + 48]; mov esi, '/'; call sb_byte
    lea rdi, [rsp + 48]; mov rsi, r15; call sb_uint
    lea rdi, [rsp + 48]; xor esi, esi; call sb_byte

    mov rdi, r12
    lea rsi, [rip + st_206]
    mov rdx, rbx
    xor ecx, ecx
    mov r8, [rsp + 1384]
    lea r9, [rsp + 1048]
    call http_send_resp

    cmp qword ptr [r12 + CONN_IS_HEAD], 0
    jne .Lst_close_ok
    mov [r12 + CONN_FILE_FD], r14
    mov rax, [rsp + 1376]
    mov [r12 + CONN_FILE_OFF], rax
    mov rax, [rsp + 1384]
    mov [r12 + CONN_FILE_REM], rax
    jmp .Lst_done

.Lst_send_416:
    mov rdi, r14
    call sys_close
    lea rdi, [rsp + 48]; lea rsi, [rsp + 1048]; mov edx, 287; call sb_init
    cmp qword ptr [rsp + 1368], 2
    jne .Lst_416_range
    lea rdi, [rsp + 48]; lea rsi, [rip + media_hdr_denied]
    mov edx, media_hdr_denied_len; call sb_mem
.Lst_416_range:
    lea rdi, [rsp + 48]; lea rsi, [rip + cr_hdr_416]; mov edx, cr_hdr_416_len; call sb_mem
    lea rdi, [rsp + 48]; mov rsi, r15; call sb_uint
    lea rdi, [rsp + 48]; xor esi, esi; call sb_byte
    mov rdi, r12
    lea rsi, [rip + st_416]
    lea rdx, [rip + ct_txt]
    lea rcx, [rip + msg_416]
    mov r8d, msg_416_len
    lea r9, [rsp + 1048]
    call http_send_resp
    jmp .Lst_done

.Lst_send_200:
    mov rdi, r12
    lea rsi, [rip + st_200]
    mov rdx, rbx
    xor ecx, ecx
    mov r8, r15
    lea r9, [rsp + 1048]
    call http_send_resp

    cmp qword ptr [r12 + CONN_IS_HEAD], 0
    jne .Lst_close_ok
    test r15, r15
    jz .Lst_close_ok

    mov [r12 + CONN_FILE_FD], r14
    mov qword ptr [r12 + CONN_FILE_OFF], 0
    mov [r12 + CONN_FILE_REM], r15
    jmp .Lst_done

.Lst_close_ok:
    mov rdi, r14
    call sys_close
    jmp .Lst_done

.Lst_close_404:
    mov rdi, r14
    call sys_close
.Lst_404_check:
    cmp qword ptr [rsp + 1368], 0
    jne .Lst_private_404
.Lst_404:
    mov rdi, r12
    lea rsi, [rip + st_404]
    lea rdx, [rip + msg_notfound]
    call http_send_error
    jmp .Lst_done

.Lst_private_404:
    mov rdi, r12
    lea rsi, [rip + st_404]
    lea rdx, [rip + ct_txt]
    lea rcx, [rip + msg_notfound]
    mov r8d, 13                  # "404 Not Found"
    lea r9, [rip + media_hdr_denied]
    call http_send_resp
    jmp .Lst_done

.Lst_403:
    mov rdi, r12
    lea rsi, [rip + st_403]
    lea rdx, [rip + msg_forbidden]
    call http_send_error

.Lst_done:
    add rsp, 1400
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    pop rbp
    ret
