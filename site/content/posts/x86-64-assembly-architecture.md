---
title: "AsmBlog 架构解析：x86-64 汇编如何驱动博客"
slug: x86-64-assembly-architecture
date: 2026-11-23
category: "技术笔记"
tags: assembly, x86-64, architecture
summary: "拆解 AsmBlog 的模块化汇编设计：Arena 内存管理、流式 Markdown 解析器、Mustache 模板引擎、epoll 事件循环与 SSG 静态生成器。"
draft: false
---

## 整体模块设计

AsmBlog 的 HTTP 服务、Markdown 解析和页面渲染使用 Intel 语法的 x86-64 汇编，由 GNU `as` 汇编。构建脚本还编译两个 C 模块，分别负责口令处理和作者登录批准校验，再将它们与 libargon2 和 C 运行库静态链接。程序启动后，从 `main.s` 的 `main` 进入 `cli_main`。

- `syscall.s`：封装 Linux x86-64 系统调用（`openat`、`read`、`write`、`mmap`、`epoll_*`、`sendfile`、`inotify_*`、`signalfd4`、`getdents64`）。
- `mem.s` 管理基于 `mmap` 的线性 Arena 分配器，并提供带容量检查的 `sbuf_t` 缓冲区。
- `markdown.s`：Front-Matter 解析 + 流式状态机 Markdown 转 HTML 引擎，同时完成 HTML 实体转义与链接协议白名单校验。
- `template.s`：Mustache 风格模板引擎，支持 `{{ var }}`、`{{{ raw }}}`、`{{> partial }}`、`{{#section}}` 与 `{{^section}}`。
- `store.s`：启动或文件变动时扫描 `content/posts/*.md` 与 `themes/<theme>/*.html`，一次性完成排序、标签倒排索引与 HTML 预渲染。
- `handlers.s` & `cli.s`：同一套 `render_*` 渲染核心同时服务于 `asmblog build`（导出纯静态 `dist/`）与 `asmblog serve`（实时 HTTP 服务）。

## 热重载如何复用 Arena？

文章内容、渲染后的 HTML 和模板共享一个 16 MiB 的匿名 `mmap` Arena。`arena_reset` 将下次分配的起点移回开头：

```asm
arena_reset:
    mov qword ptr [rip + g_arena_used], 0
    ret
```

每当 `inotify` 检测到文件改动或主循环收到 `SIGHUP`，`store_reload` 会重置 Arena 的偏移和各索引计数，再加载模板和文章。重置偏移只需一次写入，重新扫描和解析的时间则取决于站点内容。

## 为什么选择 signalfd4 + epoll？

服务器屏蔽 `SIGINT`、`SIGTERM`、`SIGHUP` 后，通过 `signalfd4` 在文件描述符上接收这些信号。`epoll` 同时等待网络连接、信号和 `inotify` 文件变动，让主循环可以在处理请求之间执行重载或退出。
