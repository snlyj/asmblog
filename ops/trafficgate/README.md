# 访问验证

公网 HTTPS 入口由 Caddy 对每个到站请求调用本机验证服务。把 `caddy.conf` 安装为 `/etc/caddy/asmblog-trafficgate.caddy`，由站点的 `ops/asmblog-security.caddy` 在业务路由前导入。网段在本机匹配，用于识别的地址取自 Caddy 的直接连接对端。若以后接入 CDN 或其他前置代理，需要随架构调整来源地址的信任配置。

普通流量直接访问。已知机房、云平台、VPN 出口及异常请求需要验证。检测根据同一地址的整体请求频率、页面与接口频率，以及登录和文章解锁的提交频率进行。频率恢复后，异常标记在 15 分钟后失效。流量超过保护上限时会收到 429 和重试时间。

全站可一次签发最多 120 道新题，之后每秒恢复 12 道的额度。三分钟内最多签发 2,280 道题，低于 4,096 道题的存储上限。签发额度用尽时，新题请求会收到 429，访客仍可查看已有题目的图片、播放语音并提交答案。

浏览器访问页面会转到 `/__verify/`。访客可以输入图片或普通话语音中的六位数字。题目 3 分钟有效，只能提交一次。通过后会回到原页面，通行凭据绑定来源 IP 和浏览器，有效 2 小时。直接访问资源或 API 的程序收到 403 时，可以从 JSON 的 `verify` 字段取得验证入口。写入请求需要在验证后重新发起。后台登录、加密文章等继续执行各自的权限检查。

验证服务以 systemd 动态用户运行，只监听 `127.0.0.1:8091`。将 Python 程序和 `digits/` 安装在 `/usr/lib/asmblog-trafficgate/`，并在 `/etc/asmblog-trafficgate/gate.env` 设置 `ASMBLOG_ORIGIN` 为实际 HTTPS 源。重启验证服务会使已签发的通行凭据失效。服务无法应答时，Caddy 会拒绝向博客转发。

作者后台的「访客管理」显示访问者的本站随机编号、浏览器系列及主版本、系统和设备大类、活动时间和封禁状态。一般资料在停止活动 30 天后过期。永久封禁所需的最小标识保留在服务独占的 `/var/lib/asmblog-visitors/`。公网网站按浏览器标记和精确 IP 的带密钥摘要执行封禁，IPv4 不扩大到整个子网，IPv6 不扩大到前缀。共享同一公网 IP 的访客都会受到该 IP 封禁影响。

作者后台和受密码保护的文章分别累计实际错误。任一来源在 1 小时内达到 4 次错误，网关会永久拒绝当时的 IP 和能确认的浏览器标记，无需站长在线。人机验证失败、网页 403、缺少登录会话及流量峰值不会独立触发永久封禁。已被封的标记出现在新网络时，该标记仍受限，新网络不会因此被自动连带封禁。后台只读，不提供解封接口。SSH 的 Fail2ban 单独按 10 分钟内 6 次符合规则的认证失败永久封禁 SSH 来源。

管理接口通过 Caddy 验证作者会话，另以内部凭据鉴别管理反代。安装 `caddy-visitor-admin.conf` 到 Caddy 的 systemd 配置覆盖目录，在仅 root 可读的 `/etc/asmblog-watch/visitor-admin.env` 中设置 `ASMBLOG_VISITOR_ADMIN` 为独立随机生成的 64 位十六进制值，并重启 Caddy 和验证服务以载入。

网段更新使用独立系统账号 `asmblog-netupdate`，它拥有 `/var/lib/asmblog-trafficgate/` 的写权限。首次运行 `systemctl start asmblog-networks.service` 成功后再启用验证服务。安装 `asmblog-networks.timer` 后，每天自动刷新；失败详情可用 `journalctl -u asmblog-networks.service` 查看。规则服务会继续使用最后一份有效数据。来源和许可见 [sources.md](sources.md)。
