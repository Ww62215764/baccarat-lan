# 一楼百家乐

**[108 桌客户端与服务端源码 · 2026-12-16](first-floor/)** · [接入与离线验证](first-floor/README.md) · [下载整个仓库](https://github.com/Ww62215764/baccarat-lan/archive/refs/heads/main.zip)

## 服务端版本核对

- **2026-12-16 仓库版**　[服务端源码快照](https://github.com/Ww62215764/baccarat-lan/tree/10c8e1025b19dba2d0aeca2fa61a4da49d51784f/first-floor/server)（`10c8e102`）。下载本仓库得到这一版源码。
- **2026-12-17 技术交付版**　`server.7z`，本仓库仅记录原包校验值，未收录该版源码。

技术交付原包的 SHA-256 为 `E2B4795F5B81266C27C3B6E8CBB3B989F5B172786C9397CDC77C640223DB9BD4`。

维护前请核对文件校验值和实际部署记录。交付日期不能用来判断线上版本。

`first-floor/` 包含三条线路的客户端、牌桌与咪牌、香港服务、网关和公司原单接口。公开代码使用示例参数，实际部署资料单独保管。

从仓库根目录运行 `python -B first-floor/tools/verify.py --tests` 可执行离线验证。下方 `work/` 保留原来的局域网演示与测试工具。

---

## 旧版 Baccarat LAN

108 桌内网百家乐测试项目。玩家用账号登录，在手机大厅查看五条路单，进桌下注和咪牌。各桌共用账号积分和库存。

### 项目入口

- `work/baccarat-hall.py` 启动大厅和桌台，处理账号会话、断线重连和牌局恢复。
- `work/baccarat-lan.py` 实现发牌、补牌、咪牌阶段和赔付规则。
- `work/baccarat-inventory.py` 保存账号、积分订单、库存流水和桌台增量存档。
- `work/baccarat-lan/` 包含大厅、桌台、管理后台和已打包的牌面、荷官及语音资源。[内网接口手册](work/baccarat-lan/integration.html)

### 内网运行

当前版本使用 Windows 和 Python，服务绑定测试机的局域网地址（可通过 `BACCARAT_HOST` 设置）。在其他主机部署时，需要调整大厅和旧链接跳转服务的绑定地址，并配置具有相应地址的 TLS 证书。

在项目根目录运行以下 PowerShell 命令。首次启动前设置 `BACCARAT_TLS_CERT`、`BACCARAT_TLS_KEY` 指向本机证书和私钥，或使用服务数据目录中已有的 `admin-tls/server.pem` 和 `admin-tls/server.key`。

```powershell
$checkpoint = Join-Path $env:LOCALAPPDATA 'BaccaratHall/hall-8777.json'
python work/baccarat-hall.py --port 8777 --checkpoint $checkpoint
```

已有存档时，在上述启动命令末尾加上 `--resume`。玩家从 `/` 登录，管理员在 `/admin/inventory` 建号和加分，`/docs/testing` 提供内网接口说明。运行数据和管理凭据由服务保存在本机数据目录。

### 隔离测试

```powershell
python work/check-baccarat-rules.py
python work/test-baccarat-settlement.py
python work/test-baccarat-room-recovery.py
python work/test-baccarat-accounts.py
node work/check-baccarat-roads.mjs
node work/check-baccarat-round-notes.mjs
```
