<p align="center">
  <img src="site/themes/sky-ribbon/static/hero-banner.jpg" alt="AsmBlog Sky Ribbon Anime Theme Banner" width="100%" style="border-radius:16px;" />
</p>

<h1 align="center">✦ AsmBlog — Pure x86-64 Assembly Anime Static Blog</h1>

<p align="center">
  <strong>~89 KiB 纯 x86-64 手写汇编零 <code>libc</code> 博客引擎 × 120fps 丝滑二次元「晴空星梦丝带」前端主题</strong><br/>
  <em>A ~89 KiB zero-libc Linux x86-64 assembly static blog engine &amp; SSG paired with a 120fps anime theme, moments timeline, curated gallery, private locked posts, video/BGM streaming, and a hidden Author Studio.</em>
</p>

<p align="center">
  <a href="https://jiehua.13-58-183-35.sslip.io/"><img src="https://img.shields.io/badge/Live%20Demo-%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-ff7eb6?style=flat-square&logo=sparkles&logoColor=white" alt="Live Demo"></a>
  <a href="https://github.com/snlyj/asmblog/actions"><img src="https://img.shields.io/github/actions/workflow/status/snlyj/asmblog/ci.yml?style=flat-square&label=CI%20%26%20Tests" alt="CI Status"></a>
  <a href="https://github.com/snlyj/asmblog/releases"><img src="https://img.shields.io/github/v/release/snlyj/asmblog?style=flat-square&color=5cb8ff" alt="Release"></a>
  <img src="https://img.shields.io/badge/Arch-Linux%20x86__64-5cb8ff?style=flat-square" alt="Linux x86_64">
  <img src="https://img.shields.io/badge/libc-ZERO-ff94c2?style=flat-square" alt="Zero libc">
  <img src="https://img.shields.io/badge/Binary-~89%20KiB-b9a4ff?style=flat-square" alt="Binary Size">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-ffd86b?style=flat-square" alt="MIT License"></a>
</p>

> [!TIP]
> **🌐 在线体验 / Live Demo**：👉 **[https://jiehua.13-58-183-35.sslip.io/](https://jiehua.13-58-183-35.sslip.io/)**
> 实际运行于纯 x86-64 `asmblog`（~89 KiB 单文件，常驻内存 ~796 KiB）+ Caddy 自动 HTTPS（HTTP/2 & HTTP/3 QUIC + Zstd），欢迎体验亚 60ms 零白屏 PJAX 切页、双层 WebP/原图插画灯箱、碎碎念动态墙、精选画廊、加密私密日记、连续 BGM 唱片机、在线视频流式播放、圆形水波纹昼夜模式与 120fps 顺滑阅读体验。

---

## ✨ 项目简介 (Overview)

**AsmBlog** 是一个为个人写作与二次元同好打造的**纯 x86-64 Linux 汇编博客框架**——整个服务端、流式 Markdown 解析器（含表格/防剧透黑幕/待办清单/提示卡片）、模板引擎、静态站生成器（SSG）、HTTP `206` 音视频流服务、零追踪阅读点赞引擎、POSIX `.tar` 整站备份、SHA-256 认证、私密文章加密锁与隐藏创作后台全部由手写 Intel 语法汇编构建，直接调用 Linux `syscall`，**不依赖 `glibc`、不依赖任何第三方库、不需要数据库**。

- **硬核到极致的内核**：静态链接剥离后仅 **~89 KiB**，单线程 `epoll` + `TCP_NODELAY` + 零拷贝 `sendfile`（支持 HTTP `Range`/`206` 音视频拖拽播放与 256 KiB 公平分片防阻塞）+ `inotify` 无停机热重载 + `madvise(MADV_DONTNEED)` 自动回收大上传页；本机 TTFB **`0.23–0.32 ms`**，线上常驻内存 **`~796 KiB`**，文件句柄零泄漏；支持 **`FROM scratch`** 极简 Docker 镜像。
- **丝滑到极致的前端**：内置二次元少女风主题 **「晴空星梦丝带 (Sky Ribbon)」**，附带原创晴空插画头图、蝴蝶结头像与 404 萌图，严守零卡顿 CSS 契约（零 `backdrop-filter` / `filter: blur` / `100dvh` / `position: sticky`），配合单 `rAF` 合并滚动主循环、`contain: layout style` 布局隔离、悬停/触碰预取与空闲延迟加载，在手机与桌面端均可稳定 **60/120fps**。

---

## 🌟 核心特性详览 (Features)

### 🎀 前台二次元与极致阅读体验（`sky-ribbon` 主题）
- **PC 双列画廊网格 + 置顶精选大卡 + 手机首屏优化**：PC 端等高双列卡片（奇数篇时第 1 篇自动横跨两列无留白），支持文章置顶（`📌 置顶`）与加密角标（`🔒 加密`）；首页顶部自动展示最新一条碎碎念动态横幅，卡片实时展示阅读/点赞角标。
- **丰富的纯汇编 Markdown 排版 + 零依赖代码高亮**：支持 **Markdown 表格**、**删除线**（`~~划掉~~`）、**二次元防剧透黑幕**（`||点我显字||`，支持悬停与手机点击切换）、**待办清单**（`- [x]` / `- [ ]`）、**五色提示卡片**（`> [!NOTE]` / `[!TIP]` / `[!IMPORTANT]` / `[!WARNING]` / `[!CAUTION]`），以及仅 ~2 KB 的零依赖多语言代码高亮器（按需懒执行，零外部请求）。
- **🔒 私密 / 密码加密文章**：文章可单独设置访问密码（磁盘仅存 SHA-256 哈希）；未解锁时服务端零泄露（不输出正文 HTML、不泄露到摘要 / Open Graph / RSS / 站内搜索），前台呈现二次元秘密笔记解锁卡片，输入正确密码后签发单篇 256-bit 随机 `HttpOnly` Cookie 即时无缝解锁（改密自动令旧 Cookie 失效）。
- **💬 碎碎念动态墙（`/moments/`）**：轻量级时间线动态，支持 1–9 图九宫格配图、心情标签筛选、置顶动态、URL 自动识别与温暖中文相对时间（`刚刚 / 3 分钟前 / 今天 / 昨天`）。
- **🖼️ 100% 博主亲选画廊（`/gallery/`）**：绝不自动混入文章封面，仅展示博主亲自放入的作品；瀑布流排版 + 分类筛选 + 零模糊手势灯箱（双指捏合/滚轮/双击缩放、拖移、下滑关闭、轻巧 WebP 秒开 + 自动无感升级完整高清原图）。
- **🎀 关于我与友链墙（`/about/`）& 🎵 跨页连续 BGM 唱片机**：个人简介、兴趣标签、社交链接与二次元友链墙；挂载于 PJAX 舞台外的左下角星梦唱片机，切页音乐不中断（绝不自动播放，与正文视频播放智能互斥暂停）。
- **♥ 零追踪阅读量与点赞**：纯内存计数 + 原子落盘 `content/stats.txt`，不引入任何第三方统计脚本，带点赞心形弹跳动效与 60 秒限速防刷。
- **丝滑交互细节**：亚 60ms 零闪烁 PJAX（支持悬停/触碰预取、连点防白屏、`scrollMemo` 滚动位置恢复与短 TTL 内存缓存）、宽屏悬浮目录 + 手机上滑目录抽屉、正文字号调节（`A- / A / A+`）、长文断点续读提醒条、相关文章推荐、`Ctrl+K` / `/` 全局命令搜索（含页面快捷直达）、`[` / `]` 键盘翻篇、圆形水波纹昼夜模式、PWA 主屏安装（`manifest.json`）与可选懒加载 Giscus 评论区。

### ✍️ 隐藏作者创作后台（前后台完全解耦）
前台导航与 `sitemap.xml` **均不暴露**后台入口，仅博主通过隐藏路径访问（默认 `/studio`，支持自定义如 `/my-secret-room`）：
- **📊 顶部站点概览小看板 & 一键发动态**：0 额外请求实时展示文章/草稿/加密数、碎碎念数、画廊作品数、累计阅读、累计获赞与媒体空间占用，点击卡片直达对应管理页；顶栏自带「⚡ 发动态」手机端一键速记入口。
- **全功能图文视频 Markdown 编辑器**：支持批量插图、100 MB 分片视频/音频上传（自动截首帧 WebP 封面）、拖拽/`Ctrl+V` 粘贴媒体、选中文字粘贴 URL 自动变链接、一键自动提取摘要、常用标签推荐芯片、表格/黑幕/待办/提示框/删除线快捷工具栏、80ms 防抖 1:1 实时分屏预览、本地自动草稿恢复、草稿前台实时预览、单篇加密密码管理与一键置顶切换。
- **交互式自由裁剪框 & 媒体素材库**：16:9 封面/头图与 1:1 头像手势自由裁剪（双指缩放 + 顶部防裁头快捷对齐）；可视媒体库选择器（插图/选封面/加入画廊）与全站引用扫描一键清理孤立残留文件。
- **在线配置热生效 & 📦 一键整站 `.tar` 备份**：免重启修改站点外观、Giscus、隐藏路径、改密；纯汇编流式生成标准 POSIX `ustar` 整站 `.tar` 压缩包，浏览器原生流式下载一键冷备全部文章、动态、画廊、统计与上传媒体。

### 🔒 开源级安全加固（全纯汇编实现）
- **密码学认证**：纯 x86-64 FIPS 180-4 SHA-256 + 常量时间比较 `ct_memeq`；登录与私密文章解锁均调用 `sys_getrandom` 生成 **256-bit 随机内存会话令牌**，支持服务端即时吊销与改密全端失效。
- **防爆破与自动 `Secure` Cookie**：HTTPS 环境下自动启用 `HttpOnly; SameSite=Lax; Secure`；后台登录（5 次）与加密文章解锁（8 次）均内置 60 秒冷却锁定（`429 Too Many Requests` + `Retry-After: 60`）。
- **严格内容与文件安全**：图片/音视频魔数校验、Markdown 原生 HTML 转义与 `javascript:` XSS 拦截、静态文件 `O_NOFOLLOW` + `../` 路径穿越拦截。

---

## 📊 性能与体积实测 (Benchmarks)

实测环境：AWS EC2 `2 vCPU / 908 MiB RAM`（Ubuntu Linux x86_64），Caddy HTTP/2 + HTTP/3 + Zstd 反代至本地 `asmblog`：

| 指标 | AsmBlog（实测值） | 传统动态博客 (PHP/Node/Python) |
| :--- | :--- | :--- |
| 静态可执行文件体积 | **`~89 KiB`**（零 `libc` 动态库依赖） | 30 MB – 200+ MB |
| 线上服务端常驻内存 (`VmRSS`) | **`~796 KiB`** | 80 MB – 500+ MB |
| 本机纯汇编 TTFB | **`0.23 – 0.32 ms`** | 15 – 150 ms |
| 20 并发压测（2,000 请求） | **`1,000 – 2,400+ req/s`**（`2000/2000 OK`） | 100 – 800 req/s |
| HTTPS (Zstd) 传输体积 | HTML **`3.96 KB`** + CSS **`17.7 KB`** + JS **`30.2 KB`** | 300 KB – 2+ MB |
| Docker 运行基础层 | **`FROM scratch`** | `node` / `php-fpm` / `python` |
| 压测后文件描述符泄漏 | **`0`** (`FDs 7 → 7`) | 视运行时而定 |

---

## 🚀 快速部署指南 (Quick Start)

### 方式一：下载预编译单文件直接运行（最省事，无需编译器）

```bash
git clone https://github.com/snlyj/asmblog.git
cd asmblog

# 从 GitHub Releases 下载仅 ~89 KiB 的 Linux x86_64 静态二进制
curl -fsSL -o asmblog https://github.com/snlyj/asmblog/releases/latest/download/asmblog-linux-x86_64
chmod +x asmblog

# （可选）生成作者后台口令哈希并写入 site/config.ini
./asmblog hash-pass "your-strong-password"

# 启动博客服务（默认端口 8080）
./asmblog serve -d site
```

### 方式二：本地从纯汇编源码编译（仅需 GNU `as` + `ld`）

```bash
git clone https://github.com/snlyj/asmblog.git
cd asmblog
bash build.sh --strip
./asmblog serve -d site
```

启动后访问：
- **博客前台**：`http://127.0.0.1:8080/`
- **隐藏作者后台**：`http://127.0.0.1:8080/studio`（未配置 `studio_pass_sha256` 时后台保持锁定只读）

### 方式三：超迷你 `FROM scratch` Docker + Caddy 自动免费 HTTPS

```bash
git clone https://github.com/snlyj/asmblog.git
cd asmblog
cp site/config.ini.example site/config.ini
# 按需修改 site/config.ini 中的站名、域名和 studio_pass_sha256

# 仅启动博客容器（监听本机 8080）：
docker compose up -d

# 一键启动自动 HTTPS（复制 Caddyfile.example -> Caddyfile 并填入你的域名）：
cp Caddyfile.example Caddyfile
docker compose --profile https up -d
```

### 方式四：纯静态生成（SSG）托管到 GitHub Pages / Cloudflare Pages

```bash
./asmblog new my-first-post "我的第一篇二次元笔记" -d site
./asmblog build -d site
# 完整静态站点已输出到 site/dist/（含首页、分页、文章、碎碎念、画廊、关于、标签、分类、搜索索引、RSS、Sitemap 与上传媒体）
```

---

## 💻 CLI 命令行参考

| 命令 | 说明 |
| :--- | :--- |
| `asmblog serve [-d dir] [-c config.ini] [-p port]` | 启动高性能 `epoll` + `inotify` 博客服务 |
| `asmblog build [-d dir] [-c config.ini] [-o dist]` | 导出完整静态站点到输出目录 |
| `asmblog new <slug> [title] [-d dir]` | 快速创建带 Front-Matter 的新 Markdown 文章 |
| `asmblog init [dir]` | 初始化一个全新空白静态站点骨架 |
| `asmblog hash-pass <password>` | 计算 `studio_pass_sha256` 口令哈希 |
| `asmblog --version \| --help` | 查看版本与帮助信息 |

---

## ⚙️ 配置与文章格式说明

### 1. 站点配置 (`site/config.ini`)

完整模板见 [site/config.ini.example](site/config.ini.example)，所有外观项也可在后台「⚙️ 站点设置」在线修改并热重载：

| 字段 | 说明 | 默认值 / 示例 |
| :--- | :--- | :--- |
| `site_name` | 站点标题 | `SkyRibbon Blog` |
| `subtitle` | 首页副标题 / 个性签名 | `Pure x86-64 Assembly Anime Static Blog ✦` |
| `author` | 博主昵称 | `Sakura` |
| `footer_text` | 底部护栏文字（留空则隐藏） | `Made with ♡ · Powered by Pure x86-64 Assembly` |
| `avatar_url` | 博主头像 URL（后台可 1:1 裁剪上传） | `/static/avatar.webp?v=3&orig=/static/avatar.jpg` |
| `banner_url` | 首页头图 URL（后台可 16:9 裁剪上传） | `/static/hero-banner.webp?v=3&orig=/static/hero-banner.jpg` |
| `site_url` | 公网完整网址（用于 RSS / Sitemap） | `https://your-domain.example` |
| `port` | 监听端口（配合 Caddy 反代推荐 `8080`） | `8080` |
| `per_page` | 首页每页文章数 (`1–50`) | `6` |
| `theme` | 主题目录名（位于 `site/themes/` 下） | `sky-ribbon` |
| `studio_path` | 自定义隐藏后台入口路径 | `/studio`（可改为 `/my-secret-room`） |
| `studio_pass_sha256` | 口令 SHA-256（用 `asmblog hash-pass` 生成） | 留空则禁用后台 |
| `giscus_repo` / `giscus_repo_id` / `giscus_category` / `giscus_category_id` | 可选 Giscus 评论配置（支持后台一键粘贴代码自动识别） | 留空则关闭评论区（零外部请求） |

### 2. 文章 Markdown Front-Matter (`site/content/posts/<slug>.md`)

```markdown
---
title: "晴空下的二次元随笔"
slug: sunny-anime-note
date: 2026-12-01
category: "日常随笔"
tags: 二次元, 插画, 随笔
cover: "/uploads/your-cover.webp?orig=/uploads/your-cover.jpg"
summary: "记录今天喜欢的插画与心情。"
pinned: false
# password_sha256: <可选 64 位 SHA-256 哈希，开启单篇私密加密>
draft: false
---

## 正文标题

支持 **粗体**、*斜体*、~~删除线~~、||防剧透黑幕||、`行内代码`、多语言代码块、表格、待办清单、提示卡片以及图文/视频：

> [!TIP]
> 在这里写一条高亮小贴士 ✦

- [x] 完成纯汇编 Markdown 表格与黑幕渲染
- [ ] 记录今天的番剧观后感

| 项目 | 亮点 |
| --- | --- |
| 内核 | 纯 x86-64 零 libc 汇编 |
| 体验 | 120fps 滚动 + 亚 60ms PJAX |
```

---

## 🧩 纯汇编模块架构 (`src/`)

项目由 18 个结构清晰的 x86-64 Intel 语法汇编源码文件（含 `defs.inc`）构成，零 C 文件、零外部库依赖：

| 模块 | 职责 |
| :--- | :--- |
| `main.s` / `cli.s` | 裸 `_start` 入口、命令行参数解析、`serve` / `build` / `new` / `init` / `hash-pass` |
| `syscall.s` | Linux x86-64 系统调用薄封装与原子文件替换 (`write_file_atomic`) |
| `mem.s` | 16 MiB `mmap` Bump Arena 分配器、有界缓冲区 `sbuf_t`、HTML/JSON/URL 编解码 |
| `config.s` | `config.ini` 解析与 URL / 路径安全校验 |
| `markdown.s` | Front-Matter 解析（含 `pinned` / `password_sha256`）与流式 Markdown→HTML（表格、删除线、黑幕、待办、提示框、XSS 清洗、`<video>`） |
| `template.s` | 轻量 Mustache 风格模板引擎（变量转义、原样输出、条件块、循环与 Partial） |
| `store.s` | 内存文章 / 标签 / 分类 / 模板索引与 `inotify` 无停机热重载 |
| `http.s` | HTTP/1.1 增量解析、RFC 8259 JSON 解码（含 `\uXXXX` 代理对）、RFC 9110 弱 ETag、`Range` & Cookie |
| `router.s` | 声明式路由表与动态 `studio_path` 匹配 |
| `handlers.s` | 首页、分页、文章（含草稿预览与私密锁门禁）、碎碎念、画廊、关于、归档、标签、分类、搜索索引、RSS、Sitemap 与弱 ETag/304 |
| `static.s` | `/static/*` 与 `/uploads/*` 零拷贝 `sendfile`、HTTP `Range`/`206` 音视频流、强 `ETag`/`304` 与路径安全拦截 |
| `sha256.s` | 纯 x86-64 FIPS 180-4 SHA-256 与常量时间内存比较 `ct_memeq` |
| `stats.s` | 零追踪内存浏览量/点赞计数、原子落盘 `content/stats.txt` 与 60 秒滑窗防刷限速 |
| `backup.s` | 纯汇编标准 POSIX `ustar` 整站 `.tar` 流式打包与内核零拷贝 `sendfile` 下载 |
| `studio.s` | 隐藏作者后台 & 私密文章解锁：随机 256-bit 会话/解锁令牌、429 防爆破、文章/分类/碎碎念/画廊/关于/歌单/媒体库/外观 CRUD 与 100MB 分片上传 |
| `net_epoll.s` | 非阻塞单线程 `epoll` 事件循环、`TCP_NODELAY`、`madvise` 内存回收、256 KiB 公平 `sendfile` 分片流式发送、优雅 `SIGTERM` 退出 |

---

## 🧪 运行全量自动化测试

```bash
bash build.sh --strip
python3 tests/test_all.py
```

测试套件完整覆盖：零 `libc` ELF 验证、CLI 命令与 `hash-pass`、SSG 导出、HTTP 协议与 10x Pipeline、`ETag`/`304`、路径穿越 `403`、前端零卡顿 CSS 规则检查、`inotify` 热重载、Markdown 扩展语法（表格/黑幕/删除线/待办/提示框）与 XSS 拦截、私密加密文章零泄露/错误密码/解锁 Cookie/改密失效/SSG 保护、后台随机 Token / 429 防爆破 / 草稿预览 / 碎碎念 / 精选画廊 / 媒体库 / 浏览点赞统计 / `.tar` 整站备份、2,000 并发压测及内存/FD 零泄漏检查。

---

## 📄 开源协议与素材版权 (License)

- 本项目全部源码以及内置原创二次元主题插画（`hero-banner.jpg`、`avatar.jpg`、`notfound.jpg`、`favicon-ribbon.svg`）均基于 **MIT License** 开源，可自由个人使用、二次开发与自托管，详见 [LICENSE](LICENSE)。
