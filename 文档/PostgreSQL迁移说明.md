# PostgreSQL 存储迁移说明（v2.0.0）

> 一句话：数据从「一堆 JSON 文件」换成「一个 PostgreSQL 库」，页面、接口、盘口逻辑全部不变；数据库没起来时仍能退回 JSON 跑，不会白屏。

## 为什么迁

原来持仓、分时、自动跟踪、账本各存各的 JSON：并发写靠整文件覆盖，多进程一写就互相盖；想按“某只票某天某分钟”查一下要遍历目录；备份只能靠复制文件夹。

换成 PostgreSQL 后：

- 单行级并发写，不会整表被覆盖；
- 分时（500 只 × 241 根 × 250 天 ≈ 3000 万行/年）按月分区，按 `(date, code)` 索引查，秒回；
- 备注/计划这类结构不固定的字段用 `jsonb`，不用改表；
- 备份一条 `pg_dump`，恢复一条 `pg_restore`。

只用 PostgreSQL 本体，不装 TimescaleDB。单机 4GB 数据量用不上时序扩展，PG 原生分区 + BRIN/普通索引足够。

## 已经在开发机跑通的部分

| 项 | 结果 |
|---|---|
| PostgreSQL 版本 | 17.6 便携版（免安装、免管理员） |
| 位置 | `D:\B1ceee\pg\pgsql`（程序） / `D:\B1ceee\pg\data`（数据） |
| 端口 | **5433**（避开本机可能已有的 5432） |
| 库 / 用户 | `xiaobing` / `postgres`，`trust` 认证、空密码，只监听 127.0.0.1 |
| 表 | `holdings`、`minute_bars`（按月分区）、`auto_track`、`trades`、`app_meta` |
| 自动跟踪 | 采集器是 node 直写 JSON，**以 JSON 为准**；每轮采集后自动镜像一份到 `auto_track`（jsonb）留档 |
| 驱动 | psycopg 3.3.9（纯 Python 版 + 便携版自带 `libpq.dll`，服务器不用联网装编译包） |
| 迁移结果 | 持仓 2 条、账本 1 天（5 条）、分时 4 个文件 964 根，库大小 8.3MB |
| 接口验证 | `/api/health` 返回 `storage:"postgres", pg:true`；`/api/db/status` 有计数；`/api/holdings` 读、POST 写（库 + JSON 双写）均通过；`/api/minute` 返回 241 根；`/api/tstats` 走库 |
| 回退 | `server/server.conf` 把 `WORKBENCH_STORAGE=postgres` 改成 `json` 或删掉该行，重启即回 JSON |

## 新增的文件

- `sql/schema.sql`：建表 + 分区 + 索引，可重复执行。
- `server/pg_store.py`：存取层。`holdings_get/set`、`minute_get/put`、`auto_track_get/set`、`stats`；分区不存在时自动建当月分区；自动把 `pg/pgsql/bin` 加进 DLL 搜索路径。
- `server/migrate_to_pg.py`：JSON → PG 幂等迁移，`--dry-run` 只看不写，原 JSON 不动。
- `工具\数据库\pg_start.bat`：启动 PG（已在跑就跳过）→ 没有库就建库 → 没有表就建表。找不到 `pg` 目录会直接退出，不影响 JSON 模式。
- `工具\数据库\pg_install.bat`：从 `vendor/` 离线装 psycopg，装不上再走联网。
- `工具\数据库\migrate_pg.bat`：双击 = 起库 + 迁移（可反复执行）。
- `工具\数据库\backup_pg.bat`：导出 `backup\xiaobing_年月日_时分.dump`。
- `vendor/psycopg-3.3.9-py3-none-any.whl`：离线驱动。

`启动工作台.bat` 已在 `cd /d "%~dp0"` 后插入一段：如果存在 `工具\数据库\pg_start.bat` 就先调它，失败只打印警告并继续，所以 JSON 模式不受影响。

## 开发机日常用法

1. 双击 `启动工作台.bat`（会自动拉起 PG）。
2. 验证：`http://127.0.0.1:8765/api/health` 看到 `"storage": "postgres", "pg": true`。
3. 看库内计数：`http://127.0.0.1:8765/api/db/status`。
4. 收盘后双击 `工具\数据库\backup_pg.bat`。

> PG 不是 Windows 服务，重启电脑后需要 `工具\数据库\pg_start.bat` 或 `启动工作台.bat` 拉一次。想开机自启，把 `工具\数据库\pg_start.bat` 的快捷方式丢进「启动」文件夹即可（不需要管理员）。

## 迁到 60.98（那台跑 8765 的机器）

前置：60.98 上没有 SSH（22 不通），只能用远程桌面 / 共享目录 / 现成的一键部署包把文件拷过去。

按顺序：

1. **装数据库程序**：把 `postgresql-17.6-1-windows-x64-binaries.zip`（在 `D:\B1ceee\pg\pg17.zip`）拷到 60.98，解压到 `D:\B1ceee\pg\pgsql`（和开发机同路径最省事；不同路径就设环境变量 `WORKBENCH_PGROOT`）。
2. **初始化数据目录**（只做一次）：
   ```
   D:\B1ceee\pg\pgsql\bin\initdb.exe -D D:\B1ceee\pg\data -U postgres -A trust -E UTF8 --locale=C
   ```
3. **装驱动**：双击 `工具\数据库\pg_install.bat`（走 `vendor` 离线装；失败再联网 `pip install psycopg`）。
4. **建库建表 + 迁数据**：双击 `工具\数据库\migrate_pg.bat`。它会起库、建 `xiaobing`、执行 `schema.sql`、把 `data/live` 下的 JSON 全量搬进去。可重复执行，不会重复计数。
5. **切存储**：编辑 `server/server.conf`，加一行 `WORKBENCH_STORAGE=postgres`，重启服务。
6. **验收**：`/api/health` 的 `storage` 为 postgres、`pg` 为 true；`/api/db/status` 计数与 JSON 对得上；打开页面看持仓、分时、做T 三块是否正常。

> 发布包升级时 `server/server.conf` 和 `data/` 是保留的，不会被覆盖。新装的机器默认没有 `WORKBENCH_STORAGE`，即默认走 JSON —— 所以**先装库、先迁移，最后才改这一行**，顺序反了也不会坏，只是仍旧读 JSON。

## 回退

任何一步出问题，改回 JSON 即可，数据没丢（迁移脚本不删 JSON，写入是双写）：

1. `server/server.conf` 里把 `WORKBENCH_STORAGE` 改成 `json`（或删掉这行）；
2. 重启 8765；
3. `/api/health` 看到 `storage:"json", pg:false` 即已回退。

数据库整个不要了：`pg_ctl -D D:\B1ceee\pg\data stop`，删 `D:\B1ceee\pg` 即可，代码侧无需改动。

## 恢复备份

```
D:\B1ceee\pg\pgsql\bin\pg_restore.exe -p 5433 -U postgres -h 127.0.0.1 -d xiaobing --clean --if-exists backup\xiaobing_20261205_1148.dump
```

## 注意

- 只监听 `127.0.0.1`，别改成 `0.0.0.0`；`trust` 认证下谁都能进。
- 端口 5433 是刻意避开 5432；要改就同时改 `工具\数据库\pg_start.bat` 的 `-p` 和 `server.conf` 的 `PG_PORT`。
- 分时表按月分区，跨月第一次写入会自动建下个月分区，不用手工维护；单月分区名 `minute_bars_YYYYMM`。
- 迁移脚本只做“插入或更新”，不会删除库里已有的行；要清空重来先 `dropdb` 再 `createdb`。
- 开发机当前 `server.conf` 已是 `postgres`；打包出去的 `server.conf` 不覆盖目标机配置，所以 60.98 上要手动加那一行。
