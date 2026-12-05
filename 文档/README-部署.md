# GitHub 版本管理与一键部署方案 · 小冰模型

> 项目代码、版本记录、发布安装包统一托管在 GitHub；目标服务器部署只要"放包 + 双击"，后续升级从 GitHub 一键拉取。

---

## 1. 仓库结构

```
<owner>/<repo>/
├── .github/workflows/release.yml    # 推送到 main 自动构建并发布
├── deploy.py                        # ★ 核心：发布构建器 + 一键部署器（零依赖）
├── 一键部署.bat                      # 服务器双击入口
├── 启动器.py                         # 无窗口入口（可改名 .pyw 做开机自启）
├── VERSION                          # 当前版本号（单一事实来源）
├── release/                         # ★ 发布产物（提交到仓库，供 update 直接读取）
│   ├── xiaobing-v1.14.5.zip         # 发布安装包
│   ├── xiaobing-v1.14.5.zip.sha256  # 整包校验
│   ├── manifest.json                # 文件清单（每文件 SHA256）
│   └── latest.json                  # 最新版本指针
├── server/  js/  css/  data/ ...    # 项目源码
└── deploy_in/                        # 服务器放置安装包的位置（本仓库留空）
```

**关键点**：`release/` 目录是"发布真相"，同时推送到 GitHub Releases（给人工下载）和仓库 raw（给 `deploy.py update` 程序化拉取）。

---

## 2. 版本命名规则

- 遵循语义化版本 `主版本.次版本.修订号`（如 `1.14.5`）。
- `VERSION` 文件是唯一权威版本源；`deploy.py build` 读它，`--version` 可临时覆盖。
- 升级规则：
  - `patch`（修订号 +1）：修 bug、改文案，不改变部署接口。
  - `minor`（次版本 +1）：加功能、向后兼容。
  - `major`（主版本 +1）：破坏性变更、不兼容旧数据。
- 发布包固定命名 `xiaobing-v<版本>.zip`，同版本内容不可变（改内容必须升版本）。

---

## 3. 完整流程

### 3.1 任意电脑提交并推送更新

```bash
# 1. 改代码
# 2. 升版本号（改 VERSION 或交给 build 处理）
# 3. 构建发布包 + 清单 + 指针
python deploy.py release --note "本次更新说明"

# 4. 提交并推送
git add -A && git commit -m "release v$(cat VERSION)" && git push
```

推送后 GitHub Actions 自动构建并发布到 Releases（见 release.yml）。
也可以纯手动：`python deploy.py build` → 把 `release/` 目录 git 提交推送即可，
服务器 `update` 靠 raw 读取 `release/latest.json` 与安装包，不依赖 Releases。

### 3.2 服务器首次部署（傻瓜式）

1. 把 `xiaobing-v<版本>.zip` 放到目标目录下的 `deploy_in\`。
2. 双击 **`一键部署.bat`**。
3. 自动完成：校验 → 解压 → 备份 → 安装 → 启动 → 健康检查。
4. 看到"部署完成 ✓"即上线。

等价命令行：

```bat
python deploy.py deploy              :: 用 deploy_in 里的包
python deploy.py deploy --from x:\path\xxx.zip
```

### 3.3 后续升级

**方式一（推荐）：上传升级包 → 一条命令更新，无需卸载旧程序（v1.14.22 起）**

1. 把新版本包 `xiaobing-v<版本>.zip` 上传到服务器（放 `deploy_in\`，或任意目录均可）。
2. 双击 **`一键升级.bat`**；有多个包时会自动选 `deploy_in\` 里最新的一个。
   也可以直接指定包路径：`一键升级.bat x:\path\xiaobing-v1.14.22.zip`，
   或命令行 `python deploy.py update --from <zip路径>`。
3. 自动完成：版本比对（防止降级）→ SHA256 校验 → **就地覆盖安装** → 启动服务 → 健康检查（失败自动回滚）。
   旧程序**全程无需卸载**：`data/` 数据、`server/server.conf` 配置、备份目录全部保留，
   与首次部署是同一条非破坏式安装链路。

**方式二：在线一键更新（服务器能访问 GitHub / jsDelivr 时）**

```bat
python deploy.py update --repo <owner>/<repo>
python deploy.py update --repo <owner>/<repo> --version 1.14.22   :: 指定版本
```

`update` 会：读 `release/latest.json` → 下载安装包 → 校验 SHA256 → 走与 `deploy` 相同的部署流程。
在线源全部不可达时，自动降级为 `deploy_in\` 里的本地包，流程与方式一一致。

**前提**：方式二需要服务器能访问 `https://raw.githubusercontent.com`（或 jsDelivr CDN）。
隔离内网服务器请用方式一。更新失败可随时 `python deploy.py rollback` 回滚到上一备份。

---

## 4. 部署包内容

```
xiaobing-v1.14.5.zip
└── xiaobing/
    ├── PACKAGE.sha256       # 整包 SHA256（解压后自校验用）
    ├── VERSION
    ├── deploy.py            # 部署器本体
    ├── 一键部署.bat
    ├── 启动器.py
    ├── index.html / js/ / css/ / vendor/
    ├── server/              # 数据服务 + 采集器 + 配置示例
    └── data/                # 初始快照/回测数据（不含 live 实盘日志）
```

打包规则：
- 排除 `.git`、`__pycache__`、`dist`、`release`、`deploy_in`、`backup`、`*.log`、`*.pyc` 等。
- 排除运行时状态 `server/_bridge.lock`、`data/live/status.json`（避免新机器误读旧 PID）。
- 持久数据 `data/` 与配置 `server/server.conf` 在部署时**跨版本保留**，不被覆盖。

---

## 5. 启动器职责

| 入口 | 触发方式 | 职责 |
|---|---|---|
| `一键部署.bat` | 运维双击 | 找 Python → 有本地包则 deploy，否则 update → 显示结果 |
| `启动器.py`（可改 `.pyw`） | 计划任务/静默 | 同上但无窗口，适合开机自启 |
| `deploy.py` | 命令行 | build / release / deploy / update / rollback / status 全功能 |

`deploy.py deploy` 内部六步：

1. **校验**：整包 SHA256。
2. **解压**：到 `.staging`，防路径穿越。
3. **解压后校验**：关键文件存在 + 逐文件可读。
4. **备份 + 持久合并**：当前代码备份到 `backup/pre-v<旧>-<时间戳>`；`data/`、`server/server.conf` 合并保留。
5. **切换 + 启动**：停旧服务 → 旧代码移走 → 新代码就位 → 启动服务。
6. **健康检查**：探活 `/api/health`；通过则成功并清旧代码，失败则**自动回滚**。

---

## 6. 失败处理与回滚策略

| 场景 | 行为 |
|---|---|
| 整包 SHA256 不匹配 | 拒绝安装，原版本不受影响 |
| 解压失败 / 路径非法 | 清空 staging，报错退出 |
| 解压后关键文件缺失 | 报错退出，不切换 |
| 启动后健康检查失败 | **自动回滚**到备份的旧版本 |
| 想手动回滚到上次部署前 | `python deploy.py rollback` |
| 下载包校验失败（update） | 不安装，报错退出 |

- 每次部署前自动备份当前代码到 `backup/pre-v<旧版本>-<时间戳>`。
- 部署历史追加写入 `backup/deploy-history.jsonl`（时间/版本/结果/SHA256/原因）。
- 回滚只替换代码，**不动 `data/` 与 `server/server.conf`**，历史记录与配置永远安全。

---

## 7. 新增 / 修改的文件清单

| 文件 | 说明 |
|---|---|
| `deploy.py`（新增） | 发布构建 + 一键部署 + 更新 + 回滚，自包含零依赖 |
| `一键部署.bat`（新增） | 服务器双击入口 |
| `启动器.py`（新增） | 无窗口入口 |
| `.github/workflows/release.yml`（新增） | 推送自动构建 + 发布 Releases |
| `.gitignore`（新增） | 排除部署运行时目录与产物 |
| `README-部署.md`（本文件，新增） | 部署方案说明 |

---

## 8. 快速上手备忘

```bash
# 开发机
python deploy.py release --note "更新说明"     # 构建 + 生成 release/
git add -A && git commit -m "release" && git push

# 服务器
python deploy.py update --repo <owner>/<repo>  # 从 GitHub 升级
python deploy.py status                        # 看版本与健康
python deploy.py rollback                      # 出问题回滚
```

> 小冰模型记录为模拟交易，不构成投资建议；市场有风险，决策需自行判断。
