---
title: "欢迎使用 AsmBlog：用 Markdown 写个人博客"
slug: welcome-to-asmblog
date: 2026-11-24
category: "日常随笔"
tags: asmblog, 静态博客, linux
summary: "用 Markdown 写文章，通过内置服务器预览，或导出为静态站点。AsmBlog 的核心使用 x86-64 汇编编写，文章直接保存在文件中。"
draft: false
---

## 文章存在哪里？

AsmBlog 把每篇文章保存为一个 Markdown 文件。你可以在本地编辑器里写作，也可以配置作者后台，在浏览器里编辑草稿。网站的公开内容可以由内置服务器托管，也可以导出后发布到静态主机。

## 日常写作流程

1. 在仓库根目录为示例站点创建一篇文章。

```bash
./asmblog new my-first-note "我的第一篇随笔" -d site
```

2. 用 `vim` 或 `nano` 编辑 `site/content/posts/my-first-note.md`，也可以通过 SFTP 或 Git 同步。还在写作时，可以把文件开头的 `draft` 改为 `true`，定稿后再改回 `false`。
3. 运行 `./asmblog serve -d site` 在线预览。服务器通过 `inotify` 监听文章改动，保存后刷新页面即可看到更新。
4. 如果使用静态托管，运行 `./asmblog build -d site`，将 `site/dist/` 中的文件发布到网站根目录。

## 核心特性一览

- **静态可执行文件**。构建时将 C 运行库与 libargon2 一并链接到 `asmblog`，生成的程序可在 x86-64 Linux 上运行。
- **完整静态生成 (`asmblog build`)**：生成首页、分页、文章页、画廊页、归档页、标签页、搜索页、`search-index.json`、`sitemap.xml` 与 `404.html`。
- **高性能内置静态服务器 (`asmblog serve`)**：基于 `epoll` 非阻塞事件循环、HTTP/1.1 Keep-Alive、`ETag / 304` 与内核 `sendfile` 零拷贝。
- **主题可自由定制**。示例使用 `site/themes/sky-ribbon/` 中的 HTML 模板和 CSS 样式，修改主题无需重新编译程序。
