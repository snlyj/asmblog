# In-place metadata filtering for authenticated image uploads. Only bytes up to
# the returned length may be written. On failure the caller discards the body.
# Read and write cursors never run backward and the write cursor never passes
# unread input. Keep encoded image/frame data and do not invoke a decoder.
.equ IMAGE_MAX_PIXELS, 67108864       # 64 Mi pixels per canvas or raster
.equ IMAGE_ANIMATION_BUDGET, 268435456
.equ IMAGE_MIN_FRAME_COST, 65536       # also bounds tiny frames to 4096
.section .rodata
.Lprivacy_jfif:
    .byte 0xff,0xe0,0,16
    .ascii "JFIF\0"
    .byte 1,1,0,0,1,0,1,0,0
.Lprivacy_exif:
    .byte 0xff,0xe1,0,34
    .ascii "Exif\0\0II"
    .byte 42,0,8,0,0,0,1,0,0x12,1,3,0,1,0,0,0,1,0,0,0,0,0,0,0
.Lprivacy_png_fixed:
    # Standard raster/color/animation chunks with a fixed payload length.
    .ascii "IHDR"; .long 13
    .ascii "gAMA"; .long 4
    .ascii "cHRM"; .long 32
    .ascii "sRGB"; .long 1
    .ascii "cICP"; .long 4
    .ascii "mDCV"; .long 24
    .ascii "cLLI"; .long 8
    .ascii "acTL"; .long 8
    .ascii "fcTL"; .long 26
.Lprivacy_png_fixed_end:
.Lprivacy_srgb_sha256:
    # Exact, publicly distributed Windows sRGB IEC61966-2.1 profile (3144 bytes).
    .ascii "2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e"
.Lprivacy_browser_srgb_sha256:
    # Chromium's standard 456-byte sRGB color profile, as emitted by Canvas.
    .ascii "12afb4d9953adee0607d347daee5b78b18d6b3cab2d572b88970703f5edb37bc"
.text

# rcx=profile, rdx=size. Only accept identical known bytes, never a profile
# name, a caller-supplied profile ID, or partial ICC segments.
.Lprivacy_public_icc:
    xor eax, eax
    cmp rdx, 3144
    je .Lprivacy_icc_hash
    cmp rdx, 456
    jne .Lprivacy_icc_done
.Lprivacy_icc_hash:
    push rsi
    push rdi
    push rdx
    sub rsp, 64
    mov rdi, rcx
    mov rsi, rdx
    mov rdx, rsp
    call sha256_hex
    mov rdi, rsp
    lea rsi, [rip + .Lprivacy_srgb_sha256]
    cmp qword ptr [rsp + 64], 456
    jne .Lprivacy_icc_compare
    lea rsi, [rip + .Lprivacy_browser_srgb_sha256]
.Lprivacy_icc_compare:
    mov edx, 64
    call ct_memeq
    add rsp, 64
    pop rdx
    pop rdi
    pop rsi
.Lprivacy_icc_done:
    ret

# Return IFD0 orientation 1..8 (1 if absent), or zero for malformed TIFF.
# Only read the first image IFD. No camera, GPS, thumbnail or other fields
# are copied or dereferenced. rcx=TIFF header, rdx=payload length.
.Lprivacy_orientation:
    cmp rdx, 8
    jb .Lprivacy_tiff_bad
    xor r10d, r10d
    cmp dword ptr [rcx], 0x002a4949
    je .Lprivacy_ifd_offset
    cmp dword ptr [rcx], 0x2a004d4d
    jne .Lprivacy_tiff_bad
    inc r10d
.Lprivacy_ifd_offset:
    mov eax, [rcx + 4]
    test r10d, r10d
    jz .Lprivacy_ifd_range
    bswap eax
.Lprivacy_ifd_range:
    cmp eax, 8
    jb .Lprivacy_tiff_bad
    sub rdx, rax
    jc .Lprivacy_tiff_bad
    cmp rdx, 6
    jb .Lprivacy_tiff_bad
    add rcx, rax
    movzx r8d, word ptr [rcx]
    test r10d, r10d
    jz .Lprivacy_ifd_entries
    rol r8w, 8
.Lprivacy_ifd_entries:
    imul eax, r8d, 12
    add eax, 6
    cmp rax, rdx
    ja .Lprivacy_tiff_bad
    add rcx, 2
    mov r11d, 1
.Lprivacy_ifd_next:
    test r8d, r8d
    jz .Lprivacy_tiff_done
    mov eax, [rcx]
    mov edx, [rcx + 4]
    movzx r9d, word ptr [rcx + 8]
    test r10d, r10d
    jz .Lprivacy_ifd_entry
    rol ax, 8
    ror eax, 16
    rol ax, 8
    rol eax, 16
    bswap edx
    rol r9w, 8
.Lprivacy_ifd_entry:
    cmp ax, 0x0112
    jne .Lprivacy_ifd_advance
    cmp eax, 0x00030112
    jne .Lprivacy_tiff_bad
    cmp edx, 1
    jne .Lprivacy_tiff_bad
    lea eax, [r9 - 1]
    cmp eax, 7
    ja .Lprivacy_tiff_bad
    mov r11d, r9d
.Lprivacy_ifd_advance:
    add rcx, 12
    dec r8d
    jmp .Lprivacy_ifd_next
.Lprivacy_tiff_done:
    mov eax, r11d
    ret
.Lprivacy_tiff_bad:
    xor eax, eax
    ret

# rdi=mutable input, rsi=len; returns cleaned length or zero. Called only
# after the upload handler's minimum length, maximum length and magic checks.
clean_image_upload:
    push rbp
    sub rsp, 8                        # keep call alignment with the original register saves
    push rbx
    push r12
    push r13
    push r14
    push r15
    mov r12, rdi
    lea r13, [rdi + rsi]
    mov rsi, rdi
    xor r15d, r15d
    mov ebp, IMAGE_ANIMATION_BUDGET
    cmp word ptr [rsi], 0xd8ff
    je .Lprivacy_jpeg
    cmp dword ptr [rsi], 0x474e5089
    je .Lprivacy_png
    cmp dword ptr [rsi], 0x38464947
    je .Lprivacy_gif
    jmp .Lprivacy_webp
.Lprivacy_bad:
    xor eax, eax
    jmp .Lprivacy_return
.Lprivacy_profile:
    mov rax, -1
    jmp .Lprivacy_return
.Lprivacy_done:
    mov rax, rdi
    sub rax, r12
.Lprivacy_return:
    pop r15
    pop r14
    pop r13
    pop r12
    pop rbx
    add rsp, 8
    pop rbp
    ret

# eax=width, edx=height. CF on zero, out-of-range side, or excessive area.
.Lprivacy_dimensions:
    lea ecx, [rax - 1]
    cmp ecx, 65534
    ja .Lprivacy_dimensions_bad
    lea ecx, [rdx - 1]
    cmp ecx, 65534
    ja .Lprivacy_dimensions_bad
    imul rax, rdx
    cmp rax, IMAGE_MAX_PIXELS
    ja .Lprivacy_dimensions_bad
    clc
    ret
.Lprivacy_dimensions_bad:
    stc
    ret
.Lprivacy_frame_dimensions:
    call .Lprivacy_dimensions
    jc .Lprivacy_frame_return
    cmp eax, IMAGE_MIN_FRAME_COST
    jae .Lprivacy_frame_charge
    mov eax, IMAGE_MIN_FRAME_COST
.Lprivacy_frame_charge:
    sub rbp, rax
.Lprivacy_frame_return:
    ret

.Lprivacy_jpeg:
    movsw
.Lprivacy_jpeg_marker:
    lea rax, [rsi + 2]
    cmp rax, r13
    ja .Lprivacy_bad
    cmp byte ptr [rsi], 0xff
    jne .Lprivacy_bad
    movzx ebx, byte ptr [rsi + 1]
    cmp bl, 0xff
    jne .Lprivacy_jpeg_kind
    inc rsi
    jmp .Lprivacy_jpeg_marker
.Lprivacy_jpeg_kind:
    cmp bl, 0xd9
    jne .Lprivacy_jpeg_segment
    test r15d, 1
    jz .Lprivacy_bad
    movsw
    jmp .Lprivacy_done
.Lprivacy_jpeg_segment:
    lea rax, [rsi + 4]
    cmp rax, r13
    ja .Lprivacy_bad
    movzx eax, word ptr [rsi + 2]
    rol ax, 8
    cmp eax, 2
    jb .Lprivacy_bad
    lea r14, [rsi + rax + 2]
    cmp r14, r13
    ja .Lprivacy_bad
    cmp bl, 0xfe                        # COM
    je .Lprivacy_jpeg_skip
    cmp bl, 0xe0
    jb .Lprivacy_jpeg_coding
    cmp bl, 0xef
    ja .Lprivacy_bad
    cmp bl, 0xe0
    je .Lprivacy_jpeg_app0
    cmp bl, 0xe1
    je .Lprivacy_jpeg_app1
    cmp bl, 0xe2
    je .Lprivacy_jpeg_app2
    cmp bl, 0xee
    jne .Lprivacy_jpeg_skip
    cmp eax, 14
    jne .Lprivacy_jpeg_skip
    cmp dword ptr [rsi + 4], 0x626f6441  # Adobe APP14 color transform
    jne .Lprivacy_jpeg_skip
    cmp byte ptr [rsi + 8], 'e'
    jne .Lprivacy_jpeg_skip
    jmp .Lprivacy_jpeg_copy
.Lprivacy_jpeg_app0:
    cmp eax, 16
    jb .Lprivacy_jpeg_skip
    cmp dword ptr [rsi + 4], 0x4649464a
    jne .Lprivacy_jpeg_skip
    cmp byte ptr [rsi + 8], 0
    jne .Lprivacy_jpeg_skip
    # Preserve JFIF color interpretation without copying embedded thumbnails.
    lea rsi, [rip + .Lprivacy_jfif]
    mov ecx, 18
    rep movsb
    jmp .Lprivacy_jpeg_skip
.Lprivacy_jpeg_app1:
    cmp eax, 8
    jb .Lprivacy_jpeg_skip
    cmp dword ptr [rsi + 4], 0x66697845
    jne .Lprivacy_jpeg_skip
    cmp word ptr [rsi + 8], 0
    jne .Lprivacy_jpeg_skip
    lea rcx, [rsi + 10]
    mov rdx, r14
    sub rdx, rcx
    call .Lprivacy_orientation
    test eax, eax
    jz .Lprivacy_bad
    cmp eax, 1
    je .Lprivacy_jpeg_skip
    # The minimum valid source IFD with this entry fits the canonical 36 bytes.
    lea rsi, [rip + .Lprivacy_exif]
    mov ecx, 36
    rep movsb
    mov byte ptr [rdi - 8], al
    jmp .Lprivacy_jpeg_skip
.Lprivacy_jpeg_app2:
    cmp eax, 14
    jb .Lprivacy_jpeg_skip
    movabs rcx, 0x464f52505f434349
    cmp qword ptr [rsi + 4], rcx       # ICC_PROFILE\0
    jne .Lprivacy_jpeg_skip
    cmp dword ptr [rsi + 12], 0x00454c49
    jne .Lprivacy_jpeg_skip
    cmp eax, 16
    jb .Lprivacy_bad
    cmp word ptr [rsi + 16], 0x0101
    jne .Lprivacy_profile
    lea rcx, [rsi + 18]
    mov rdx, r14
    sub rdx, rcx
    call .Lprivacy_public_icc
    test eax, eax
    jz .Lprivacy_profile
    jmp .Lprivacy_jpeg_copy
.Lprivacy_jpeg_skip:
    mov rsi, r14
    jmp .Lprivacy_jpeg_marker
.Lprivacy_jpeg_coding:
    cmp bl, 0xc0
    jb .Lprivacy_bad
    cmp bl, 0xcf
    jbe .Lprivacy_jpeg_frame
    cmp bl, 0xda
    jb .Lprivacy_bad
    cmp bl, 0xdd
    ja .Lprivacy_bad
    jmp .Lprivacy_jpeg_copy
.Lprivacy_jpeg_frame:
    cmp bl, 0xc8                        # JPG extension, no known image semantics
    je .Lprivacy_bad
    cmp bl, 0xc4                        # DHT and DAC have no raster dimensions
    je .Lprivacy_jpeg_copy
    cmp bl, 0xcc
    je .Lprivacy_jpeg_copy
    cmp eax, 8                          # SOF precision, height, width, components
    jb .Lprivacy_bad
    movzx eax, word ptr [rsi + 7]
    rol ax, 8
    movzx edx, word ptr [rsi + 5]
    rol dx, 8
    call .Lprivacy_frame_dimensions
    jc .Lprivacy_bad
    or r15d, 2
.Lprivacy_jpeg_copy:
    mov rcx, r14
    sub rcx, rsi
    rep movsb
    cmp bl, 0xda
    jne .Lprivacy_jpeg_marker
    test r15d, 2
    jz .Lprivacy_bad
    or r15d, 1
    mov r8, rsi
.Lprivacy_jpeg_scan:
    cmp r8, r13
    jae .Lprivacy_bad
    cmp byte ptr [r8], 0xff
    jne .Lprivacy_jpeg_scan_byte
    lea rax, [r8 + 2]
    cmp rax, r13
    ja .Lprivacy_bad
    movzx eax, byte ptr [r8 + 1]
    test eax, eax
    jz .Lprivacy_jpeg_scan_pair
    cmp al, 0xff                        # fill bytes may precede a restart marker
    je .Lprivacy_jpeg_scan_byte
    cmp al, 0xd0
    jb .Lprivacy_jpeg_scan_end
    cmp al, 0xd7
    ja .Lprivacy_jpeg_scan_end
.Lprivacy_jpeg_scan_pair:
    inc r8
.Lprivacy_jpeg_scan_byte:
    inc r8
    jmp .Lprivacy_jpeg_scan
.Lprivacy_jpeg_scan_end:
    mov rcx, r8
    sub rcx, rsi
    rep movsb
    jmp .Lprivacy_jpeg_marker

.Lprivacy_png:
    cmp dword ptr [rsi + 4], 0x0a1a0a0d
    jne .Lprivacy_bad
    movsq
    lea rax, [rsi + 8]
    cmp rax, r13
    ja .Lprivacy_bad
    cmp dword ptr [rsi + 4], 0x52444849  # IHDR first
    jne .Lprivacy_bad
.Lprivacy_png_chunk:
    lea rax, [rsi + 12]
    cmp rax, r13
    ja .Lprivacy_bad
    mov ebx, [rsi]
    bswap ebx
    lea r14, [rsi + rbx + 12]
    cmp r14, r13
    ja .Lprivacy_bad
    mov eax, [rsi + 4]
    cmp eax, 0x444e4549                  # IEND
    je .Lprivacy_png_end
    cmp eax, 0x54414449                  # IDAT
    jne .Lprivacy_png_palette
    or r15d, 1
    jmp .Lprivacy_png_copy
.Lprivacy_png_palette:
    cmp eax, 0x45544c50                  # PLTE, at most 256 RGB triples
    jne .Lprivacy_png_fixed_start
    cmp ebx, 768
    ja .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_fixed_start:
    lea rcx, [rip + .Lprivacy_png_fixed]
    lea rdx, [rip + .Lprivacy_png_fixed_end]
.Lprivacy_png_fixed_loop:
    cmp rcx, rdx
    je .Lprivacy_png_variable
    cmp eax, [rcx]
    jne .Lprivacy_png_next_fixed
    cmp ebx, [rcx + 4]
    jne .Lprivacy_bad
    cmp eax, 0x52444849                 # IHDR canvas; dimensions mandatory
    je .Lprivacy_png_canvas
    cmp eax, 0x4c546366                 # fcTL: sequence, width, height
    je .Lprivacy_png_frame
    cmp eax, 0x4c546361                 # acTL: declared animation frame count
    jne .Lprivacy_png_copy
    mov eax, [rsi + 8]
    bswap eax
    dec eax
    cmp eax, IMAGE_ANIMATION_BUDGET / IMAGE_MIN_FRAME_COST - 1
    ja .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_canvas:
    test r15d, 2
    jnz .Lprivacy_bad
    or r15d, 2
    mov eax, [rsi + 8]
    mov edx, [rsi + 12]
    bswap eax
    bswap edx
    call .Lprivacy_dimensions
    jc .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_frame:
    mov eax, [rsi + 12]
    mov edx, [rsi + 16]
    bswap eax
    bswap edx
    call .Lprivacy_frame_dimensions
    jc .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_next_fixed:
    add rcx, 8
    jmp .Lprivacy_png_fixed_loop
.Lprivacy_png_variable:
    cmp eax, 0x534e5274                  # tRNS, alpha samples
    jne .Lprivacy_png_sbit
    cmp ebx, 256
    ja .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_sbit:
    cmp eax, 0x54494273                  # sBIT
    jne .Lprivacy_png_background
    cmp ebx, 4
    ja .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_background:
    cmp eax, 0x44474b62                  # bKGD
    jne .Lprivacy_png_apng
    cmp ebx, 6
    ja .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_apng:
    cmp eax, 0x54416466                  # fdAT
    jne .Lprivacy_png_extra
    cmp ebx, 4
    jb .Lprivacy_bad
    jmp .Lprivacy_png_copy
.Lprivacy_png_extra:
    cmp eax, 0x50434369                  # iCCP can contain private profile text
    je .Lprivacy_profile
    cmp eax, 0x66495865                  # eXIf (TIFF header, no Exif prefix)
    jne .Lprivacy_png_unknown
    lea rcx, [rsi + 8]
    mov edx, ebx
    call .Lprivacy_orientation
    cmp eax, 1                           # preserve non-default direction or reject
    jne .Lprivacy_bad
    jmp .Lprivacy_png_skip
.Lprivacy_png_unknown:
    test al, 0x20                        # unknown critical chunks cannot be removed
    jz .Lprivacy_bad
.Lprivacy_png_skip:
    mov rsi, r14                         # strips text, timestamps and other metadata
    jmp .Lprivacy_png_chunk
.Lprivacy_png_copy:
    mov rcx, r14
    sub rcx, rsi
    rep movsb
    jmp .Lprivacy_png_chunk
.Lprivacy_png_end:
    test ebx, ebx
    jnz .Lprivacy_bad
    test r15d, 1
    jz .Lprivacy_bad
    mov ecx, 12
    rep movsb
    jmp .Lprivacy_done                  # discard any payload after the terminator

.Lprivacy_gif:
    cmp word ptr [rsi + 4], 0x6137       # GIF87a
    je .Lprivacy_gif_header
    cmp word ptr [rsi + 4], 0x6139       # GIF89a
    jne .Lprivacy_bad
.Lprivacy_gif_header:
    lea r14, [rsi + 13]
    cmp r14, r13
    ja .Lprivacy_bad
    movzx eax, word ptr [rsi + 6]
    movzx edx, word ptr [rsi + 8]
    call .Lprivacy_dimensions
    jc .Lprivacy_bad
    movzx ecx, byte ptr [rsi + 10]
    call .Lprivacy_gif_table
    cmp r14, r13
    ja .Lprivacy_bad
    mov rcx, r14
    sub rcx, rsi
    rep movsb
.Lprivacy_gif_block:
    cmp rsi, r13
    jae .Lprivacy_bad
    movzx eax, byte ptr [rsi]
    cmp al, 0x3b
    je .Lprivacy_gif_end
    cmp al, 0x2c
    je .Lprivacy_gif_image
    cmp al, 0x21
    jne .Lprivacy_bad
    lea r14, [rsi + 2]
    cmp r14, r13
    ja .Lprivacy_bad
    movzx eax, byte ptr [rsi + 1]
    cmp al, 0xf9                         # graphic control extension
    je .Lprivacy_gif_control
    cmp al, 1                            # plain text is rendered on the image
    je .Lprivacy_bad
    cmp al, 0xff
    jne .Lprivacy_gif_drop_extension
    lea rax, [rsi + 14]
    cmp rax, r13
    ja .Lprivacy_bad
    cmp byte ptr [rsi + 2], 11
    jne .Lprivacy_gif_drop_extension
    movabs rax, 0x455041435354454e       # NETSCAPE / ANIMEXTS
    cmp [rsi + 3], rax
    jne .Lprivacy_gif_animexts
    cmp dword ptr [rsi + 10], 0x302e3245
    je .Lprivacy_gif_loop_count
    jmp .Lprivacy_gif_drop_extension
.Lprivacy_gif_animexts:
    # ICCRGBG1012 profile extension
    mov rdx, [rsi + 3]
    shl rdx, 16
    shr rdx, 16
    movabs rax, 0x424752434349
    cmp rdx, rax
    je .Lprivacy_profile
    movabs rax, 0x535458454d494e41
    cmp [rsi + 3], rax
    jne .Lprivacy_gif_drop_extension
    cmp dword ptr [rsi + 10], 0x302e3153
    jne .Lprivacy_gif_drop_extension
.Lprivacy_gif_loop_count:
    lea r14, [rsi + 19]
    cmp r14, r13
    ja .Lprivacy_bad
    cmp word ptr [rsi + 14], 0x0103
    jne .Lprivacy_bad
    cmp byte ptr [rsi + 18], 0
    jne .Lprivacy_bad
    jmp .Lprivacy_gif_copy
.Lprivacy_gif_control:
    lea r14, [rsi + 8]
    cmp r14, r13
    ja .Lprivacy_bad
    cmp byte ptr [rsi + 2], 4
    jne .Lprivacy_bad
    cmp byte ptr [rsi + 7], 0
    jne .Lprivacy_bad
    jmp .Lprivacy_gif_copy
.Lprivacy_gif_drop_extension:
    xor ebx, ebx                         # drop all comment and application subblocks
    jmp .Lprivacy_gif_subblocks
.Lprivacy_gif_image:
    lea r14, [rsi + 10]
    cmp r14, r13
    ja .Lprivacy_bad
    movzx eax, word ptr [rsi + 5]
    movzx edx, word ptr [rsi + 7]
    call .Lprivacy_frame_dimensions
    jc .Lprivacy_bad
    movzx ecx, byte ptr [rsi + 9]
    call .Lprivacy_gif_table
    cmp r14, r13
    jae .Lprivacy_bad
    inc r14                              # LZW minimum code size
    or r15d, 1
    mov ebx, 1
.Lprivacy_gif_subblocks:
    cmp r14, r13
    jae .Lprivacy_bad
    movzx eax, byte ptr [r14]
    inc r14
    test eax, eax
    jz .Lprivacy_gif_blocks_done
    add r14, rax
    jmp .Lprivacy_gif_subblocks
.Lprivacy_gif_blocks_done:
    test ebx, ebx
    jnz .Lprivacy_gif_copy
    mov rsi, r14
    jmp .Lprivacy_gif_block
.Lprivacy_gif_copy:
    mov rcx, r14
    sub rcx, rsi
    rep movsb
    jmp .Lprivacy_gif_block
.Lprivacy_gif_end:
    test r15d, 1
    jz .Lprivacy_bad
    movsb
    jmp .Lprivacy_done
.Lprivacy_gif_table:
    test cl, 0x80
    jz .Lprivacy_gif_table_done
    and ecx, 7
    mov eax, 6
    shl eax, cl
    add r14, rax
.Lprivacy_gif_table_done:
    ret

.Lprivacy_webp:
    cmp dword ptr [rsi], 0x46464952      # RIFF
    jne .Lprivacy_bad
    cmp dword ptr [rsi + 8], 0x50424557   # WEBP
    jne .Lprivacy_bad
    mov eax, [rsi + 4]
    cmp eax, 4
    jb .Lprivacy_bad
    lea rax, [rsi + rax + 8]
    cmp rax, r13
    ja .Lprivacy_bad
    mov r13, rax                         # never copy trailing data outside the RIFF
    mov ecx, 12
    rep movsb
.Lprivacy_webp_chunk:
    cmp rsi, r13
    je .Lprivacy_webp_end
    lea rax, [rsi + 8]
    cmp rax, r13
    ja .Lprivacy_bad
    mov ebx, [rsi + 4]
    lea r14, [rsi + rbx + 8]
    mov eax, ebx
    and eax, 1
    add r14, rax
    cmp r14, r13
    ja .Lprivacy_bad
    mov eax, [rsi]
    cmp eax, 0x20385056                  # VP8
    je .Lprivacy_webp_raster
    cmp eax, 0x4c385056                  # VP8L
    je .Lprivacy_webp_raster
    cmp eax, 0x48504c41                  # ALPH
    je .Lprivacy_webp_copy
    cmp eax, 0x58385056                  # VP8X
    je .Lprivacy_webp_flags
    cmp eax, 0x4d494e41                  # ANIM
    je .Lprivacy_webp_animation
    cmp eax, 0x464d4e41                  # ANMF
    je .Lprivacy_webp_frame
    cmp eax, 0x50434349                  # ICCP
    jne .Lprivacy_webp_exif
    lea rcx, [rsi + 8]
    mov edx, ebx
    call .Lprivacy_public_icc
    test eax, eax
    jz .Lprivacy_profile
    jmp .Lprivacy_webp_copy
.Lprivacy_webp_exif:
    cmp eax, 0x46495845                  # EXIF
    jne .Lprivacy_webp_skip
    lea rcx, [rsi + 8]
    mov edx, ebx
    cmp ebx, 6
    jb .Lprivacy_bad
    cmp dword ptr [rcx], 0x66697845
    jne .Lprivacy_webp_tiff
    cmp word ptr [rcx + 4], 0
    jne .Lprivacy_bad
    add rcx, 6
    sub rdx, 6
.Lprivacy_webp_tiff:
    call .Lprivacy_orientation
    cmp eax, 1
    jne .Lprivacy_bad
.Lprivacy_webp_skip:
    mov rsi, r14
    jmp .Lprivacy_webp_chunk
.Lprivacy_webp_flags:
    cmp ebx, 10
    jne .Lprivacy_bad
    mov eax, [rsi + 12]                 # little-endian uint24 width-1 and height-1
    and eax, 0xffffff
    inc eax
    mov edx, [rsi + 14]
    shr edx, 8
    inc edx
    call .Lprivacy_dimensions
    jc .Lprivacy_bad
    and byte ptr [rsi + 8], 0x32         # preserve known ICC, alpha and animation
    and dword ptr [rsi + 8], 0xff
    jmp .Lprivacy_webp_copy
.Lprivacy_webp_animation:
    cmp ebx, 6
    jne .Lprivacy_bad
    jmp .Lprivacy_webp_copy
.Lprivacy_webp_frame:
    cmp ebx, 24
    jb .Lprivacy_bad
    mov eax, [rsi + 14]
    and eax, 0xffffff
    inc eax
    mov edx, [rsi + 17]
    and edx, 0xffffff
    inc edx
    mov r11d, eax
    shl r11, 32
    or r11, rdx                         # compare ANMF and embedded raster geometry
    call .Lprivacy_frame_dimensions
    jc .Lprivacy_bad
    # Animation frames contain nested RIFF chunks. Admit only raster and alpha
    # chunks, inspect their bounds and clear padding before copying the frame.
    lea r8, [rsi + 24]
    lea r9, [rsi + rbx + 8]
    xor r10d, r10d
.Lprivacy_webp_subchunk:
    cmp r8, r9
    je .Lprivacy_webp_frame_end
    lea rax, [r8 + 8]
    cmp rax, r9
    ja .Lprivacy_bad
    mov eax, [r8]
    cmp eax, 0x48504c41
    je .Lprivacy_webp_subsize
    cmp eax, 0x20385056
    je .Lprivacy_webp_subraster
    cmp eax, 0x4c385056
    jne .Lprivacy_bad
.Lprivacy_webp_subraster:
    mov edx, [r8 + 4]
    lea rcx, [r8 + rdx + 8]
    cmp rcx, r9
    ja .Lprivacy_bad
    mov rcx, r8
    call .Lprivacy_webp_read_size
    jc .Lprivacy_bad
    shl rax, 32
    or rax, rdx
    cmp rax, r11
    jne .Lprivacy_bad
    inc r10d
.Lprivacy_webp_subsize:
    mov eax, [r8 + 4]
    lea r8, [r8 + rax + 8]
    cmp r8, r9
    ja .Lprivacy_bad
    test al, 1
    jz .Lprivacy_webp_subchunk
    cmp r8, r9
    jae .Lprivacy_bad
    mov byte ptr [r8], 0
    inc r8
    jmp .Lprivacy_webp_subchunk
.Lprivacy_webp_frame_end:
    cmp r10d, 1
    jne .Lprivacy_bad
    jmp .Lprivacy_webp_seen
.Lprivacy_webp_raster:
    mov rcx, rsi
    mov edx, ebx
    call .Lprivacy_webp_read_size
    jc .Lprivacy_bad
    call .Lprivacy_frame_dimensions
    jc .Lprivacy_bad
.Lprivacy_webp_seen:
    or r15d, 1
.Lprivacy_webp_copy:
    test bl, 1
    jz .Lprivacy_webp_aligned
    mov byte ptr [r14 - 1], 0
.Lprivacy_webp_aligned:
    mov rcx, r14
    sub rcx, rsi
    rep movsb
    jmp .Lprivacy_webp_chunk
.Lprivacy_webp_end:
    test r15d, 1
    jz .Lprivacy_bad
    mov rax, rdi
    sub rax, r12
    sub eax, 8
    mov [r12 + 4], eax
    jmp .Lprivacy_done

# rcx=bounded VP8/VP8L chunk header, edx=payload bytes; return eax=width, edx=height.
.Lprivacy_webp_read_size:
    cmp dword ptr [rcx], 0x4c385056
    je .Lprivacy_webp_lossless_size
    cmp edx, 10
    jb .Lprivacy_dimensions_bad
    test byte ptr [rcx + 8], 1          # WebP stores a VP8 key frame
    jnz .Lprivacy_dimensions_bad
    mov eax, [rcx + 11]
    and eax, 0xffffff
    cmp eax, 0x2a019d
    jne .Lprivacy_dimensions_bad
    movzx eax, word ptr [rcx + 14]
    movzx edx, word ptr [rcx + 16]
    and eax, 0x3fff
    and edx, 0x3fff
    ret
.Lprivacy_webp_lossless_size:
    cmp edx, 5
    jb .Lprivacy_dimensions_bad
    cmp byte ptr [rcx + 8], 0x2f
    jne .Lprivacy_dimensions_bad
    mov eax, [rcx + 9]
    test eax, 0xe0000000                # only lossless version zero is defined
    jnz .Lprivacy_dimensions_bad
    mov edx, eax
    and eax, 0x3fff
    shr edx, 14
    and edx, 0x3fff
    inc eax
    inc edx
    clc
    ret
