# AsmBlog 备份与恢复

生产实例由 Caddy 转发至 `127.0.0.1:8080`。在站点的 `config.ini` 中设置 `bind_address = 127.0.0.1`，修改监听地址后重启服务。`asmblog-ingress.service` 负责主机上独立的 nftables 规则。

`backup-site.sh` 将配置、文章和上传文件打包，使用接收方的公开证书生成加密副本。服务器保留最近七个日期的快照。定时拉取使用独立的 SSH 身份和强制命令 `read-backup.sh`。客户端检查归档字节数和 SHA-256，并补拉服务器上尚未同步的日期。工作机保留 30 天的完整归档，并保底保留最近七个已验证的日期。

## 从工作机副本恢复

恢复时需要与生成归档时所用接收证书配对的私钥。请在服务器以外妥善保管。日常拉取无需该私钥。恢复时选择一个归档，在新的私有目录运行以下命令，将占位文件名替换成实际路径。

```sh
openssl cms -decrypt -binary -inform DER -in archive.tar.gz.cms -inkey recovery-key.pem -out restored.tar.gz
tar -tzf restored.tar.gz
mkdir restored-site
tar -xzf restored.tar.gz -C restored-site
```

还原内容为 `config.ini` 与 `content/`。程序和主题使用该部署对应的源码版本。先在独立目录核对文章和上传文件，再决定是否切换线上站点。

## 永久封禁的独立恢复

`asmblog-ban-backup.timer` 每 15 分钟检查一次封禁状态。独立归档只包含网页永久封禁的带密钥摘要、签名密钥和 SSH 永久封禁 IP。归档在有变化时更新，每个 UTC 日期至少产生一份密文。受限 SSH 账号通过 `security-list` 与 `security-get YYYYMMDD` 读取密文。Windows 拉取任务在站点备份目录的 `security` 子目录按日期和摘要保存。后台备份下载只提供站点备份。

现有接收证书为 `/etc/asmblog/backup-recipient.pem`。如果部署了 `/etc/asmblog/backup-recovery-recipient.pem`，站点和封禁归档会在同一个 CMS 容器中给两个接收方各封装一份内容密钥。既有归档仍需当时的接收私钥。

恢复演练在与生产隔离的机器上进行。先核对下载文件的 SHA-256，使用该文件对应的恢复私钥。以下命令从标准输入读取解密内容，仅在新目录生成最小访客库和精确 SSH 地址列表。应确认整条解密管道成功，再使用输出。

```bash
set -o pipefail
umask 077
openssl cms -decrypt -binary -inform DER -in security-backup.tar.gz.cms -recip recovery-cert.pem -inkey recovery-key.pem |
  tar -xzOf - permanent-bans.jsonl |
  python3 -I -B ban_recovery.py restore ./new-ban-state
```

新机重建时，在首次开放网站前停止流量门禁，将恢复的 `visitors.sqlite3` 安装到门禁的 StateDirectory，属主使用该服务用户，权限设为 0600，再启动门禁。SSH 保护应先启用永久封禁配置，再以 root 运行 `python3 -I -B ban_recovery.py apply-ssh ./new-ban-state/sshd-permanent.txt`。此命令会核对生效列表，并保留目标机器原有 SSH 封禁。已有业务数据的门禁库需要单独规划合并，恢复工具只生成新的离线目录。新机应单独恢复或重新登记管理者的第二因素。

## 网站权限与发布

生产服务使用独立的 `asmblog` 用户。`asmblog-sandbox.conf` 将站点挂载到服务内部的 `/run/asmblog/site`。主题只读，宿主机上的 SSH 目录、备份和发布目录不对服务开放。网站写稿及上传到 `content/`，后台设置通过替换 `config.ini` 保存。管理用户 `ubuntu` 属于 `asmblog` 组，负责部署与读取备份所需的数据。

本站将 `asmblog-http-limits.caddy` 导入 Caddy 的全局配置，并将 `asmblog-security.caddy` 导入 HTTPS 站点。后者的 `SITE_ORIGIN` 和 `BACKEND_ADDR` 分别替换为完整的 HTTPS 来源和本机后端地址。Caddy 覆盖客户端来源标头，把后台写操作交给只读会话接口预检。新增可信脚本请放入主题的 `static/` 目录。发布时先验证 Caddy 配置，再检查登录、上传、画廊和导出。

素材库中新上传的文件默认仅作者可读。在公开文章、画廊、歌单或站点外观中引用之后，访客才可读取。仅用于密码文章的文件随对应文章解锁；草稿的独占文件只对作者开放。同一文件也用于公开内容时按公开素材处理。静态导出只包含可公开的上传文件；修改后需要重新导出。对外部托管的文件，访问权限取决于相应主机。

## 自托管实例的管理入口

在 Windows 管理机的 `open-admin.ps1` 副本中，将 `$siteName` 和 `$originIp` 设为自己的公开域名及从服务商控制台确认的源站 IPv4。脚本只接受该站点内的路径，独立浏览器配置会固定连接这一地址，并按域名验证 HTTPS 证书。可以用 `.\open-admin.ps1 -Path /gallery/` 检查前台。

使用手机配对功能时，先把 `phone-studio-access.py` 顶部的 `ORIGIN` 改为本实例的 HTTPS 来源，例如 `https://blog.example.org` 应替换成自己的域名。将配置好的脚本安装在配对程序指定的位置，脚本和上级目录由 root 拥有，仅允许 root 写入。配对完成后，本机控制台才会显示作者入口并提供可选的改密步骤。DNS 巡检也应使用同一域名与经独立核对的地址。[巡检配置](health/README.md)
