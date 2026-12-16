# 一楼百家乐 · 108 桌

2026-12-16 同步的一楼客户端与服务端源码。国内、海外、备用三个入口共享一套游戏静态文件。此目录使用示例部署参数，保留了正式版的牌局、库存、账务处理及旧版原单兼容逻辑。

## 先看这些文件

| 模块 | 入口 |
| --- | --- |
| 选桌大厅和路单 | [hall.html](client/hall-2f0be27ed2c501/hall.html) · [roads.js](client/hall-2f0be27ed2c501/roads.js) |
| 牌桌与咪牌 | [desk.html](client/hall-2f0be27ed2c501/desk.html) · [table.js](client/hall-2f0be27ed2c501/table.js) · [table.css](client/hall-2f0be27ed2c501/table.css) · [squeeze.html](client/hall-2f0be27ed2c501/squeeze.html) |
| 一楼宿主与提示框 | [entries](client/entries/) · [606-notices.js](client/shared/606-notices.js) |
| 香港服务入口 | [formal_server.py](server/hk/formal_server.py) |
| 桌况、原单和余额 | [hall_tables.py](server/hk/hall_tables.py) · [hall_ledger.py](server/hk/hall_ledger.py) · [hall_wallet.py](server/hk/hall_wallet.py) |
| 牌局、库存与兼容模块 | [server/hk](server/hk/) |
| 网关和公司接口 | [proof.py](server/gateway/proof.py) · [B002Settle.ashx](server/company-iis/B002Settle.ashx) · [SQL](server/company-iis/App_Data/) |

## 离线验证

在仓库根目录运行以下命令。建议使用 Python 3.10 和 Node.js 22 或更新版本。

```sh
python -B first-floor/tools/verify.py --tests
```

工具核对校验清单、Python 和 JavaScript 语法、三条线路的文件引用及 42 段内嵌语音索引。如果没有 Node.js，会明确跳过 JavaScript 语法检查。两组回归只使用内存或临时 SQLite，覆盖 108 桌限额、双账号原单隔离、草稿、封盘、库存拒单、重复确认、重启恢复、咪牌及回执重放。离线测试不调用外部钱包。

## 导出业务代码

[示例配置](deployment.example.json) 使用保留域名、示例地址和虚构的账户与数据库标识。使用下面的命令可以先导出一份示例，在新目录里查看 27 份文件的原始结构。

```sh
python -B first-floor/tools/export.py first-floor/deployment.example.json ../first-floor-example
```

参数依次为配置文件、新的输出目录。实际环境使用仓库外单独保存的配置文件，完整替换各项示例值，确保入口和服务端配置一致。工具会先校验源文件和参数，再生成 `client/` 与 `server/`。它不会覆盖已有目录、连接数据库或发布服务。保持原始快照不变，导出后再进行项目适配。

[源码清单](SOURCE.json) 记录公开版文件的摘要及各配置项的替换次数。[SHA256SUMS](SHA256SUMS) 覆盖本目录除自身外的文件。请勿将实际配置、证书、凭据、业务数据或导出目录提交到公开仓库。

## 集成边界

- 在一楼的网页和 Android 宿主页面中，国内、海外、备用分别使用 `cn.js`、`h5.js`、`backup.js`。它们对应原 `606-company-view` 脚本槽，通用提示脚本对应 `606-notices`。每个槽只加载一次。各线路静态目录见 `SOURCE.json` 中的 `routes`。
- 一楼主包提供 Cocos 场景、`System.import`、登录态、余额刷新和音频控制。大厅需在同源框架中通过 `parent.bjlObserved` 与宿主通信。直接打开静态 HTML 无法替代宿主。
- 108 桌主流程使用协议版本 2。香港服务使用 Python 3.10、SQLite、OpenSSL 和外部运行配置。库存库、签名材料、反向代理、网关的 Python cryptography 库及运行权限由部署环境提供。
- 公司接口依赖 IIS、.NET Framework、公司公共程序集、身份校验接口以及既有 SQL Server 数据结构。四份 SQL 由处理程序带参调用。请勿作为建库脚本批量执行。
- 公开版不含一楼主包、生产账号数据、数据库、密钥、证书及线上运行日志。旧版局域网示例保留在 [work](../work/)。
