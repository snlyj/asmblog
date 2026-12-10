# AsmBlog

AsmBlog 是一个用手写 x86-64 汇编实现核心功能的 Linux 个人博客引擎。文章是 Markdown 文件，主题是 HTML 模板，无需数据库。同一个 `asmblog` 程序既可以运行博客和作者后台，也可以把文章、画廊和搜索索引导出为静态站点。[浏览在线示例](https://jiehua.sitey.my/)

![AsmBlog 内置「晴空星梦丝带」主题的首页插画](site/themes/sky-ribbon/static/hero-banner.webp)

## 运行博客还是导出静态站点？

| 使用场景 | 命令 | 能得到什么 |
| --- | --- | --- |
| 自托管博客 | `./asmblog serve -d site` | 阅读网站、在线编辑与预览、文章口令解锁、阅读量与点赞。修改文章后，服务会自动重新载入内容。 |
| 静态托管 | `./asmblog build -d site` | 可直接发布的 HTML、主题资源、公开媒体、搜索索引和站点地图。草稿从导出中排除，受口令保护的文章只生成锁定页。 |

两种模式都使用仓库中的示例站点 [site/](site/)。默认主题「晴空星梦丝带」（Sky Ribbon）包含分类、标签、归档、站内搜索和独立画廊。读者可以按标签找文章、用目录跳到长文中的某一节，也可以在画廊放大查看作者选入的图片。

## 快速开始

在 x86-64 Linux 上克隆仓库。以下构建命令适用于 Debian 和 Ubuntu。

```bash
git clone https://github.com/snlyj/asmblog.git
cd asmblog
sudo apt-get update
sudo apt-get install binutils gcc libc6-dev libargon2-dev file
bash build.sh --strip
./asmblog serve -d site
```

打开 [本地博客首页](http://127.0.0.1:8080/)。如只需本机预览，可在启动前将 `site/config.ini` 中的 `bind_address` 设为 `127.0.0.1`。

使用预编译版时，从同一发行版本下载 `asmblog-linux-x86_64`、`SHA256SUMS.txt` 和配套源码。在下载目录运行 `sha256sum -c SHA256SUMS.txt`，然后将二进制放到源码根目录，命名为 `asmblog` 并运行 `chmod +x asmblog`。[GitHub Releases](https://github.com/snlyj/asmblog/releases)

## 写作与发布

在仓库根目录打开另一个终端，创建第一篇文章。

```bash
./asmblog new first-note "第一篇笔记" -d site
```

打开 `site/content/posts/first-note.md`。文件开头的字段控制标题、网址、分类和发布状态，第二个 `---` 后面就是正文。`new` 默认生成已发布文章，写作期间可将 `draft` 设为 `true`，定稿后再改回 `false`。

```markdown
---
title: "第一篇笔记"
slug: first-note
date: 2026-01-15
category: "随笔"
tags: 写作, 日常
summary: "从一张草图开始的周末记录。"
draft: false
---

## 周末速写

这次只带了铅笔和一本速写本。
```

正文支持表格、代码块、任务清单、删除线、提示框和可点开阅读的防剧透文字。可选的 `cover` 设置封面，`pinned` 将文章置顶。仓库中有一篇可直接对照源文件阅读的[排版示例](site/content/posts/markdown-syntax-showcase.md)。

要发布静态版本，运行以下命令，在本机预览生成的页面。

```bash
./asmblog build -d site
python3 -m http.server 8000 --bind 127.0.0.1 --directory site/dist
```

打开 [静态预览](http://127.0.0.1:8000/)。发布时把 `site/dist/` 的内容放到静态主机的网站根路径，文章页和主题资源都从根路径寻址。更新文章或将文章转为草稿后，重新构建，并让托管端同步删除本次导出中已移除的文件。

## 作者后台与站点配置

使用 `sky-ribbon` 主题和 `serve` 模式时，作者可以在后台用 Markdown 编辑和预览草稿、上传图像与音视频、挑选画廊作品、管理分类和调整站点外观。默认后台路径是 `/studio`。运行 `./asmblog hash-pass`，按提示输入作者口令，将输出的整行配置写入 `site/config.ini`，替换原有的 `studio_pass_sha256` 行。该字段留空时关闭作者登录。生产环境的后台登录还需要配置访问网关的二次验证。[访问网关说明](ops/trafficgate/README.md)

| 配置项 | 用途 |
| --- | --- |
| `site_name`、`subtitle`、`author` | 首页站名、副标题和作者署名 |
| `site_url` | 生成站点地图和分享链接时使用的公开网址 |
| `theme`、`per_page` | 选择 `site/themes/` 下的主题并设置每页文章数 |
| `studio_path` | 设置作者后台入口 |
| `bind_address`、`port` | 设置 HTTP 服务的监听地址和端口 |
| `dist_dir` | 设置静态输出目录，示例站点使用 `dist` |

更多外观与 Giscus 评论配置见[配置文件示例](site/config.ini.example)。升级使用旧口令格式的站点时，先备份站点并暂停写入，再运行 `python3 ops/migrate-passwords.py --site site --binary ./asmblog`。追加 `--check` 可检查是否还有待迁移的校验值。[口令迁移脚本](ops/migrate-passwords.py)

## Docker 部署

在 x86-64 主机上，以下命令会构建镜像，将仓库中的 `site/` 挂载到容器，并通过主机的 `127.0.0.1:8080` 提供服务。镜像内的应用使用静态可执行文件和 `scratch` 运行层。

```bash
docker compose up -d --build
```

要启用 HTTPS，请将 `Caddyfile.example` 复制为 `Caddyfile`，把示例域名改成已解析到这台主机的域名，开放所需的 HTTP 和 HTTPS 端口，然后运行 `docker compose --profile https up -d`。Compose 的 HTTPS 配置提供反向代理。需要在线写作时，还要配置作者登录所需的访问网关。[Compose 配置](docker-compose.yml) · [Caddy 配置示例](Caddyfile.example)

## 代码与测试

HTTP 解析、`epoll` 事件循环、Markdown 解析、模板渲染和静态生成均在汇编核心中实现。口令派生和作者登录批准校验使用 C，构建时静态链接 libargon2 与 C 运行库。

| 路径 | 从这里可以看到 |
| --- | --- |
| [src/](src/) | `net_epoll.s` 接收请求，`router.s` 分发请求，`markdown.s` 和 `template.s` 负责渲染，`cli.s` 提供命令行入口 |
| [site/themes/](site/themes/) | Sky Ribbon 与 default 主题的模板和静态资源 |
| [ops/](ops/) | 访问网关、健康检查、备份和恢复工具 |
| [tests/](tests/) | 涵盖命令行、HTTP 服务、静态发布、后台登录和媒体可见性的测试 |

在独立的 Linux 仓库副本中构建后，可运行下面两组测试。集成测试会修改副本中的示例站点。项目的持续集成配置列出了其余检查。[CI 工作流](.github/workflows/ci.yml)

```bash
python3 tests/test_all.py
python3 tests/test_cli_publish.py
```

`./asmblog --help` 可查看完整命令。要从最小站点开始，可用 `./asmblog init my-blog` 创建独立目录，再用 `./asmblog serve -d my-blog` 预览。

## 许可证

源码与随附的主题插画采用 MIT 许可证。素材说明见 [LICENSE](LICENSE)。
