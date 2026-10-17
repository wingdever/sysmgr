# JSON API 规范

- 基地址：`http://127.0.0.1:5180`
- 按 `(method, path)` 分发：读用 **GET**，写用 **POST / DELETE**（路径存在但方法不符返回 `405`）。
- 响应均为 `application/json; charset=utf-8`，`cache-control: no-store`。
- 请求 `Host` 头必须在白名单内，否则 `403`。
- 模块路由命名空间：`/api/<moduleId>/...`。
- 写请求体为 JSON（`content-type: application/json`，≤1MB）；非法 JSON 返回 `400`。
- 唯一需要提权的模块是 **services** 的 system 范围写操作，它经特权助手转发；
  其余写操作（projects/ports/apps 的登记）只改本机 SQLite，无需特权。

## 通用错误

```json
{ "error": "错误信息" }
```

`403` Host 不在白名单 · `404` 路径/资源不存在 · `405` 方法不允许 · `400` 请求非法 · `500` 服务端错误。

---

# Core（与子系统无关）

## GET /api/health
```json
{ "ok": true, "service": "sysmgr" }
```

## GET /api/modules

模块清单与全部已声明的特权动作。

```json
{
  "modules": [
    { "id": "packages", "title": "包管理", "description": "pacman / AUR 的包查询与更新" }
  ],
  "actions": [
    { "module": "packages", "id": "packages.install", "requiresRoot": true, "description": "安装包" }
  ]
}
```

## GET /api/host

主机信息（OS/CPU/内存/磁盘）。

```json
{
  "hostname": "wing",
  "kernel": "7.2.9-arch1-1",
  "distro": { "id": "arch", "pretty": "Arch Linux" },
  "cpus": 20,
  "loadAvg": [1.2, 1.1, 1.5],
  "mem": { "total": 16427065344, "free": 9430945792, "used": 6996119552 },
  "uptimeSec": 107406.49,
  "disk": {
    "totalBytes": 472304377856,
    "usedBytes": 403435134976,
    "freeBytes": 47626043392,
    "usedPercent": 89.4
  }
}
```

> `disk.usedPercent` 采用与 `df` 一致的口径（排除保留块）。

## GET /api/overview

首页概览：主机信息 + 各模块贡献的摘要卡片。

```json
{
  "host": { "hostname": "wing", "...": "..." },
  "modules": [
    { "label": "已安装包", "value": 1366 },
    { "label": "孤儿包", "value": 17, "hint": "pacman -Qdtq" },
    { "label": "外部包", "value": 36, "hint": "通常来自 AUR" },
    { "label": "pacman 缓存", "value": "5.5 GiB" }
  ]
}
```

## GET /api/db

持久化状态：数据库路径、schema 版本（`PRAGMA user_version`）、用户表清单。

```json
{
  "path": "/home/wing/.local/share/sysmgr/sysmgr.db",
  "schemaVersion": 5,
  "tables": ["desktop", "known_port", "port_claim", "project", "project_tag",
             "setting", "tag", "unmanaged", "unmanaged_service"]
}
```

> 数据库只存 sysmgr 自己的领域数据，详见 [database.md](database.md)。

## GET /api/fs/dirs

只读目录浏览：列出某目录下的**子目录**（不含文件），供"选择路径"类界面使用。
`path` 省略时从当前用户主目录开始；`hidden=1` 时包含以 `.` 开头的目录。

```json
{
  "path": "/home/wing/Projects",
  "name": "Projects",
  "parent": "/home/wing",
  "home": "/home/wing",
  "shortcuts": [{ "label": "主目录", "path": "/home/wing" }],
  "entries": [{ "name": "blog", "path": "/home/wing/Projects/blog", "hidden": false }],
  "truncated": false
}
```

- `parent` 为 `null` 表示已在根目录；`shortcuts` 只含**确实存在**的常用目录。
- 目录不存在 / 不是目录返回 `400`；无权限返回 `403`。
- 仅返回目录名，**不读文件内容**；单目录最多 2000 项（`truncated` 标记）。
- 用途：projects 模块的「导入项目」。浏览器原生目录选择器出于隐私**不交出绝对路径**，
  故目录树由后端提供。

---

# packages 模块

## GET /api/packages/installed

- 查询参数：`q`（按包名子串，大小写不敏感）

```json
{
  "total": 2,
  "items": [
    { "name": "bash", "version": "5.2.037-1" },
    { "name": "zsh", "version": "5.9-4" }
  ]
}
```

## GET /api/packages/search

- 查询参数：`q`（必填用于实际搜索）；空 `q` 返回空数组。

```json
{
  "query": "zsh",
  "items": [
    {
      "repo": "extra",
      "name": "zsh",
      "version": "5.9.2-1",
      "installed": null,
      "description": "A very advanced and programmable command interpreter"
    }
  ]
}
```

## GET /api/packages/updates

```json
{
  "source": "pacman -Qu",
  "updates": [{ "name": "linux", "current": "6.10.1-1", "next": "6.10.2-1" }]
}
```

`source` 为 `"checkupdates"`（若装了 pacman-contrib）或 `"pacman -Qu"`。

## GET /api/packages/orphans

```json
{ "orphans": ["ffmpeg6.1-debug", "go"] }
```

## GET /api/packages/foreign

```json
{ "foreign": ["yay-bin", "google-chrome"] }
```

## GET /api/packages/info/:name

单包详情，合并 `pacman -Qi`（已安装）与 `pacman -Si`（仓库）。
两侧都不存在返回 `404`；包名非法（`../`、以 `-` 开头等）亦视为不存在。

```json
{
  "name": "zsh",
  "installed": null,
  "repo": { "Repository": "extra", "Name": "zsh", "Version": "5.9.2-1", "...": "..." }
}
```

## GET /api/packages/cache

```json
{ "bytes": 5919659354, "human": "5.5 GiB" }
```

## GET /api/packages/graph

以某个已安装包为**中心**、按参数取一个**子图**。边 `A → B` 表示「A 依赖 B」
（**有向图，可能有环**）。这套参数是「视图的可调旋钮」，不是某个图的专用接口。

- 查询参数：
  - `name`（必填）：中心包名。缺省 → `400`；未安装 → `404`。
  - `depth`：展开层数，默认 `1`，夹在 `1..3`。
  - `direction`：`both`（默认）/ `deps`（它依赖的）/ `rdeps`（依赖它的）。
  - `excludeRoot`：`1`/`true` 时**把中心排除出节点集**——于是只剩「其余节点**相互之间**」
    的联系（诱导子图）。注意指向中心的边会一并丢弃。
  - `minDegree`：只保留「**本子图内**连接数 ≥ N」的节点（降噪），默认 `0`，夹在 `0..100`。
    中心不受此限。
  - `limit`：节点数上限，默认 `300`，夹在 `1..1500`。**按子图内连接数降序取前 N 个**，中心必留。

```json
{
  "root": "bash",
  "depth": 1,
  "direction": "both",
  "excludeRoot": false,
  "minDegree": 0,
  "nodes": [
    { "name": "bash", "version": "5.3.20-1", "deps": 3, "rdeps": 129,
      "depth": 0, "side": "root", "viewDegree": 4 },
    { "name": "readline", "version": "8.3-1", "deps": 2, "rdeps": 40,
      "depth": 1, "side": "dep", "viewDegree": 2 }
  ],
  "edges": [{ "from": "bash", "to": "readline" }],
  "truncated": false,
  "filtered": 0,
  "unresolved": 0
}
```

- `side`：`root` / `dep`（它依赖的，画在左）/ `rdep`（依赖它的，画在右）；BFS 先到先按最小深度落位。
- `nodes[].deps` / `rdeps`：**全系统**的出/入度（判断枢纽程度用）。
- `nodes[].viewDegree`：**本子图内**的连接数（出边 + 入边）。排除中心后，指向中心的边不计入 ——
  所以"只靠中心相连"的包在此为 `0`，`minDegree` 正是拿它做降噪依据。
- `truncated`：被 `limit` 截断；`filtered`：被 `minDegree` 筛掉的节点数。

**典型用法**（"所有依赖 glibc 的包构成的图，不含 glibc"）：

```
GET /api/packages/graph?name=glibc&direction=rdeps&depth=1&excludeRoot=1&limit=1500
→ 905 个节点 / 4348 条边        # 再叠加 minDegree=3 → 697 个节点 / 4068 条边
```

## GET /api/packages/graph/overview

全系统依赖图的**聚合视角**（整张 1300+ 节点的图是毛线团，故只给统计 + 骨架）。

- 查询参数：`limit`（排行与骨架规模，默认 `60`，夹在 `10..200`）

```json
{
  "total": 1366,
  "edges": 7313,
  "unresolved": 0,
  "noRdeps": 230,
  "topRdeps": [{ "name": "glibc", "version": "2.44+r50+g1848099f063e-1", "rdeps": 905 }],
  "backbone": { "limit": 60, "nodes": [], "edges": [] }
}
```

- `noRdeps`：没有任何包依赖它的包数（顶层应用 / 叶子）。
- `backbone`：被依赖最多的 `limit` 个包，以及它们**相互之间**的依赖边。

**数据来源与成本**：`pacman -Qi`（**不带参数 = 全部已安装**）一次给出每个包的
`Depends On` / `Provides` / `Version`，实测 1366 个包约 `0.19s`，故**实时计算、不落库**。
依赖 token 不全是包名，需两轮归位：① 版本约束（`binutils>=2.28` → `binutils`）；
② 虚拟提供 / soname（`awk`、`libreadline.so=8-64` → 由 `Provides` 映射回真实包）。
两轮都归位不了的计入 `unresolved`（如实上报，绝不伪造节点）；自环（自己的 soname）丢弃。

---

# projects 模块

项目登记（名称 / 目录 / 说明），并把端口归属到项目。项目目录是 ports 模块把进程
`cwd` 归到项目的依据；端口归属存放在 `port_claim.project_id`（由 ports 模块的接口写入）。

## GET /api/projects

```json
{
  "items": [
    { "id": 1, "name": "blog", "description": "博客", "path": "/home/wing/Projects/blog",
      "createdAt": 1792107926359, "updatedAt": 1792107926359 }
  ]
}
```

## GET /api/projects/:id

单个项目；不存在返回 `404`。

## POST /api/projects

新建项目，成功返回 `201`。`name` 必填（≤100，唯一）；`path` 可选但必须是**绝对路径**
（≤500）；`description` 可选（≤2000）。重名返回 `409`。

```json
{ "name": "blog", "path": "/home/wing/Projects/blog", "description": "博客" }
```

## PUT /api/projects/:id

局部更新（只传要改的字段）。重名返回 `409`，不存在返回 `404`。

## DELETE /api/projects/:id

删除项目，返回 `{ "deleted": true|false }`。关联端口的**登记会保留**，仅解除归属
（`port_claim.project_id` 为 `ON DELETE SET NULL`）。

---

# ports 模块

## GET /api/ports/listening

本机监听端口（TCP + UDP）与占用进程。非 root：本人进程可见 PID/工作目录，
其他用户（如 root）属主的监听仅返回端口（`processes` 为空）。

```json
{
  "total": 24,
  "exposed": 13,
  "entries": [
    {
      "protocol": "tcp",
      "state": "LISTEN",
      "address": "127.0.0.1",
      "port": 8765,
      "peer": "0.0.0.0:*",
      "scope": "loopback",
      "processes": [
        {
          "name": "python3",
          "pid": 947514,
          "fd": 3,
          "user": "wing",
          "cwd": "/home/wing/Projects/demo",
          "exe": "/usr/bin/python3",
          "cmdline": "python3 -m http.server 8765"
        }
      ]
    },
    {
      "protocol": "tcp",
      "state": "LISTEN",
      "address": "0.0.0.0",
      "port": 8091,
      "peer": "0.0.0.0:*",
      "scope": "any",
      "processes": [
        { "name": "darkhttpd", "pid": 404303, "fd": 14, "user": "wing", "cwd": "/home/wing/Projects/webpage" }
      ]
    }
  ]
}
```

- `scope`：`loopback`（仅本机）/ `any`（通配，对外）/ `other`（具体地址、多播等）。
- `exposed`：等于 `scope !== "loopback"` 的条目数。
- `cwd` / `exe` / `cmdline` / `user` 为 **best-effort**：无权限时为 `null`。
  `exe`（`/proc/<pid>/exe`）供 apps 模块把端口归到应用。

## GET /api/ports/registry

**端口对账表**：实时监听 × 已登记结论 × 推断建议。这是"探索端口用途"的主界面数据。

```json
{
  "stats": { "listening": 30, "matched": 1, "unclaimed": 29, "idle": 0 },
  "entries": [
    {
      "protocol": "tcp", "port": 5180, "address": "127.0.0.1", "scope": "loopback",
      "state": "LISTEN",
      "processes": [{ "name": "node-MainThread", "pid": 964152, "fd": 24, "cwd": "/home/wing/Projects/sysmgr" }],
      "claim": { "port": 5180, "protocol": "tcp", "purpose": "sysmgr 自己", "projectId": null, "source": "manual", "...": "..." },
      "suggestion": null,
      "status": "matched"
    },
    {
      "protocol": "tcp", "port": 22, "address": "0.0.0.0", "scope": "any", "state": "LISTEN",
      "processes": [],
      "claim": null,
      "suggestion": { "purpose": "ssh", "source": "known-port", "projectId": null },
      "status": "unclaimed"
    }
  ]
}
```

- `status`：`matched`（已登记且监听）/ `unclaimed`（待探索）/ `idle`（已登记未运行）。
- 未登记条目的 `suggestion` 由证据推断（`project` / `known-port` / `process` / `none`）。

## POST /api/ports/claim

登记或更新某端口的用途（自然键 `port + protocol`）。成功返回 `201`。

```json
{ "port": 8080, "protocol": "tcp", "purpose": "博客前端", "description": "dev server",
  "projectName": "blog", "projectPath": "/home/wing/Projects/blog", "unit": null, "source": "manual" }
```

- `purpose` 必填（≤200 字符）；`port` 须为 1..65535；`protocol` ∈ `tcp|udp|both`。
- `projectName` 若给出且项目不存在，会**自动创建**项目并关联。
- 非法输入返回 `400`。

## DELETE /api/ports/claim/:protocol/:port

删除一条登记。返回 `{ "deleted": true|false }`。

## GET /api/ports/known

`known_port` 常见端口表（推断提示来源）。

## POST /api/ports/associate

关联 / 解除"端口 ↔ 项目"（只改归属，**不动用途**）。

```json
{ "port": 8080, "protocol": "tcp", "projectId": 1, "purpose": "可选，仅新建登记时使用" }
```

- `projectId` 为整数即关联、为 `null` 即解除；项目不存在返回 `400`。
- 端口**已登记**：保留原 `purpose`/`description`/`unit`，仅改 `project_id`。
- 端口**未登记**：用 `purpose`（前端默认传项目名）新建一条登记（`201`）；缺 `purpose` 返回 `400`。

---

# apps 模块

**应用视图**：把"有界面的软件"实时聚合出来——**不新增实体表**（见
[docs/apps.md](apps.md)）。应用 = 主体（pacman 包 / 本地目录 / sysmgr 项目）×
界面面（`.desktop` 启动项 / 监听端口），由后端 join `pacman` + `ss` + 项目/登记得出。

## GET /api/apps

- 查询参数：`hidden=1` 时**附带** `NoDisplay=true`（有 desktop 但不进菜单）的条目；默认不列。
- 除 `assignedProjectId`（来自 `desktop` 表的手工指派）外，其余字段都是实时推导、**不落库**。

```json
{
  "total": 95,
  "stats": { "apps": 95, "gui": 94, "web": 4, "packaged": 86, "unmanaged": 8, "running": 4 },
  "desktopDirs": ["/home/wing/.local/share/applications", "/usr/share/applications"],
  "items": [
    {
      "id": "exec:/usr/bin/alacritty",
      "name": "Alacritty",
      "ui": ["gui"],
      "exec": "/usr/bin/alacritty",
      "dir": "/usr",
      "package": "alacritty",
      "projectId": null,
      "projectName": null,
      "assignedProjectId": null,
      "launchers": [
        { "path": "/usr/share/applications/Alacritty.desktop", "name": "Alacritty",
          "icon": "Alacritty", "categories": ["System", "TerminalEmulator"],
          "terminal": false, "noDisplay": false, "execRaw": "alacritty",
          "exec": "/usr/bin/alacritty", "args": [], "package": "alacritty" }
      ],
      "ports": [],
      "running": false
    },
    {
      "id": "project:1",
      "name": "sysmgr",
      "ui": ["web"],
      "exec": null,
      "dir": "/home/wing/Projects/sysmgr",
      "package": null,
      "projectId": 1,
      "projectName": "sysmgr",
      "assignedProjectId": null,
      "launchers": [],
      "ports": [
        { "port": 5180, "protocol": "tcp", "purpose": "sysmgr", "listening": true,
          "scope": "loopback", "suggested": false }
      ],
      "running": true
    }
  ]
}
```

- `id`：`exec:<可执行>` / `cmd:<可执行> <参数…>`（同 exe 不同参数时，如 Steam 游戏）/
  `desktop:<路径>` / `project:<id>`。
- `ui`：`gui`（有 desktop 启动项）/ `web`（有监听端口）；可同时具备。
- `package`：拥有**该 desktop 文件**的 pacman 包；`null` = 无主（解压安装 / 手工放置）。
- `projectId` / `projectName`：**解析后**的归属 = 手工指派优先，否则按 exe 路径推导。
- `assignedProjectId`：**手工指派**到的项目（来自 `desktop` 表）；`null` = 未指派、归属靠推导。
- `ports[].suggested`：归属仅为推断（尚无 `port_claim` 结论）。
- `stats.unmanaged`：有 GUI 但无 pacman 包的应用数。

## POST /api/apps/assign

手工指派"某组 desktop 启动项 → 项目"（只改归属；`projectId: null` 即解除）。
应用归属的写入收口在 apps 模块（`desktop` 表由 apps 拥有），与 `ports/associate` 同构。
成功指派返回 `201`；解除返回 `200`。

```json
{ "paths": ["/home/wing/.local/share/applications/我的博客.desktop"], "projectId": 1 }
```

- `paths`：**非空**字符串数组（最多 200 个）；也可用单个 `path` 简写。
  每项必须是**绝对路径**且以 `.desktop` 结尾。指派一个"多启动项应用"时，
  前端会把该应用的全部 `launchers[].path` 一起提交。
- `projectId`：正整数即指派（项目不存在返回 `400`）；`null` 即解除（删除对应行）。
- 手工指派**优先于** exe 路径推导；被指派的应用也会**继承该项目的端口**
  （于是可能显示为 `界面：GUI + Web`）。
- 返回 `{ "ok": true, "projectId": 1, "updated": 1, "removed": 0 }`。

---

# desktops 模块

**desktop 文件观察**：把本机 `.desktop` 文件**原样**列出来（含应用页会丢弃的
`NoDisplay` / 非 `Application` / 无效条目），并说明**为何没进应用**。
全部实时读取、**不落库、无表**（见 [docs/desktops.md](desktops.md)）。本模块只有 GET。

## GET /api/desktops

```json
{
  "total": 194,
  "stats": { "total": 194, "apps": 95, "noDisplay": 98, "hidden": 0,
             "notApplication": 0, "invalid": 1, "unmanaged": 19, "orphan": 96 },
  "desktopDirs": ["/home/wing/.local/share/applications", "/usr/share/applications"],
  "items": [
    {
      "path": "/usr/share/applications/Alacritty.desktop",
      "name": "Alacritty",
      "icon": "Alacritty",
      "type": "Application",
      "execRaw": "alacritty",
      "exec": "/usr/bin/alacritty",
      "args": [],
      "terminal": false,
      "noDisplay": false,
      "hidden": false,
      "categories": ["System", "TerminalEmulator"],
      "package": "alacritty",
      "appId": "exec:/usr/bin/alacritty",
      "appName": "Alacritty",
      "status": "app",
      "reason": null
    }
  ]
}
```

- `status`：`app`（进菜单）/ `no-display`（`NoDisplay=true`）/ `hidden` /
  `not-application` / `invalid`；`reason` 是未进应用的人类可读原因。
- `exec` / `args`：与 `GET /api/apps` 同一套解析（字段码、`env` 前缀已剔除）。
- `package`：拥有**该 desktop 文件**的 pacman 包；`null` = 无主。
- `appId` / `appName`：**归属应用**（与「应用」页同口径，按命令键交叉引用）；
  `null` = 未归入任何应用（如仅由无菜单项构成的命令）。

## GET /api/desktops/content

读取某个**已枚举** `.desktop` 文件的原始内容（只读）。

- 查询参数：`path`（绝对路径，必填）。
- 只接受本次枚举到的文件；缺 `path` 或路径不在 desktop 目录内 → `400`。
- 超过 `256 KiB` → `413`。
- 返回 `{ "path": "...", "bytes": 194, "content": "[Desktop Entry]\n…" }`。

---

## GET /api/services/units

systemd 单元清单（**实时**，不落库）。`scope=all`（默认）时合并系统与用户两个范围。

- 查询参数：`scope` = `all` | `system` | `user`。
- 返回：

```json
{
  "scope": "all",
  "counts": { "total": 880, "failed": 4, "on": 738, "inactive": 138,
              "enabled": 21, "transient": 602, "services": 165, "timers": 4 },
  "perScope": { "system": { … }, "user": { … } },
  "items": [
    { "unit": "sshd.service", "scope": "system", "type": "service",
      "load": "loaded", "active": "active", "sub": "running",
      "description": "OpenSSH Daemon",
      "fileState": "enabled", "transient": false, "failed": false, "on": true }
  ],
  "agent": { "available": true, "socket": "/run/sysmgr/agent.sock", "hint": "" }
}
```

- `fileState`：来自 `list-unit-files`（`enabled`/`disabled`/`static`/`masked`/`generated`/
  `transient`）；`null` = **没有单元文件**（`systemd-run` 临时单元等）。
- `transient`：`fileState` 为 `null` 或 `transient`。
- `agent.available=false` 时 `hint` 给出安装特权助手的命令（见 `/api/services/action`）。

## GET /api/services/unit/:unit

单个单元的详情（`systemctl show` 的原始属性 + 一组关键属性）。

- 查询参数：`scope` = `system`（默认） | `user`。
- `unit` 非法（路径穿越 / 选项注入 / 无已知后缀）→ `400`；单元不存在（`LoadState=not-found`）→ `404`。
- 返回 `{ "unit": "...", "scope": "system", "props": { "Id": ["…"], "ExecStart": ["…","…"] },
  "key": { "ActiveState": "active", … } }`：`props` 保留同名多值（如多行 `ExecStart`），
  `key` 是精选属性的首个值。

## GET /api/services/timers

定时器清单。查询参数 `scope` = `system`（默认） | `user`。

- 返回 `{ "scope": "system", "items": [{ "unit": "shadow.timer", "scope": "system",
  "activates": "shadow.service", "nextMs": 1792166400000, "lastMs": 1792080029583 }] }`
- 只给**绝对时间**（epoch 毫秒）：实测 `list-timers --output=json` 的 `left` 与 `next`
  是同一个时间戳、`passed` 含义也对不上，"还剩多久"由前端现算。

## GET /api/services/boot

启动耗时（`systemd-analyze` + `systemd-analyze blame`）。

- 返回 `{ "phases": [{"name":"firmware","ms":19944}, …], "totalMs": 41361,
  "targetMs": 10145, "summary": "Startup finished in …", "blame": [{"unit":"man-db.service","ms":20464}],
  "error": null }`（`blame` 已按耗时降序，默认取前 40 条）。

## GET /api/services/logs

日志尾部（`journalctl`）。

- 查询参数：`scope` = `system`（默认） | `user`；`unit`（可选，**留空 = 该范围全部日志**）；
  `lines` = 1..5000（默认 `200`）。
- `unit` 非法 → `400`。返回 `{ "unit": "…"|null, "scope": "…", "lines": 200,
  "text": "2026-10-16T10:49:46+08:00 wing node[…]: …\n", "error": null }`。

## POST /api/services/action

**写操作**：启停 / 重启 / 重载 / 启禁用 / 重置失败。**范围决定权限路径**（见 `docs/services.md` §4）。

- 请求体：

```json
{ "scope": "user", "unit": "sysmgr.service", "verb": "restart" }
```

- `verb` ∈ `start` `stop` `restart` `reload` `enable` `disable` `reset-failed`。
- `scope=user` → 本进程直接执行 `systemctl --user …`（**免 root**）；
  `scope=system` → 转发给**特权助手**（root）。
- 返回（两种路径同形）：

```json
{ "scope": "system", "unit": "NetworkManager.service", "verb": "restart",
  "via": "agent", "ok": true, "code": 0, "stdout": "", "stderr": "" }
```

- `via` = `"direct"`（user 范围）或 `"agent"`（system 范围）。
- 作业类动词带 `--no-block`：**立即返回**，随后刷新 `/api/services/units` 看结果。
- 错误：`unit`/`verb`/`scope` 非法 → `400`；system 范围但**未安装助手** → `503`（附安装命令）；
  助手拒绝该动作（白名单/参数）→ `502`。

---

## 写操作现状（特权执行器已实现）

写操作以 **POST** 形式出现，经由特权执行器（`src/helper/`）。动作 id 已在
`/api/modules` 的 `actions` 中声明：

| 动作 id | 需要 root | 状态 | 说明 |
|---|---|---|---|
| `services.start` / `stop` / `restart` / `reload` / `enable` / `disable` / `reset-failed` | 是（仅 system 范围） | ✅ 已实现 | 见 `POST /api/services/action` |
| `packages.install` | 是 | ⏳ 仅声明 | 安装包 |
| `packages.remove` | 是 | ⏳ 仅声明 | 卸载包 |
| `packages.upgrade` | 是 | ⏳ 仅声明 | 升级（或全量） |
| `packages.clean-cache` | 是 | ⏳ 仅声明 | 清理下载缓存 |
| `ports.kill` | 否 | ⏳ 仅声明 | 结束占用端口的进程（仅限本人进程） |

全局串行化已在助手中实现（一次只跑一个动作）。
> 注：会话令牌 / CSRF / 鉴权 / 审计等安全类措施**明确不做**，见 `dev-status.md` 决策 10。

---

# unmanaged 模块

> 一个页面回答：**这台机器上还有什么软件是 pacman 不认识的、谁在管它、我确认过吗。**
> 设计（边界、白名单、归类顺序、为什么只落三样）见 [unmanaged.md](unmanaged.md)。

**所有路径都用查询参数传**（候选都是含 `/` 的绝对路径，放进路径段会与按段匹配冲突）。
`path` 必须**绝对且已展开**（`~/x` 会被拒绝）、不含 `..`、长度 ≤ 500：
格式不合法 → `400`；**路径不存在** → `404`。

`kind` 取值与含义：

| `kind` | 含义 | `owner` |
|---|---|---|
| `unmanaged` | pacman 不认识、也没发现其它管理器在管 | `null` |
| `pacman` | 由 pacman 包（含 AUR）拥有 | 包名，如 `android-platform` |
| `project` | 位于已登记项目的目录下 | `null` |
| `toolchain` | 入口链接指向 npm / pipx / uv / cargo / flatpak 的目录 | 管理器名，如 `npm` |
| `venv` | **目录本身**是 Python 虚拟环境（顶层有 `pyvenv.cfg`） | `venv` |
| `linkfarm` | 内容几乎全是符号链接（入口目录，不是软件本体） | `null` |

**本模块不声明任何 `requiresRoot` 动作**：写操作只碰自己的 SQLite 与 `project` 表。

## GET /api/unmanaged/inventory

候选清单：**实时扫描 + 现场归类 + 库里结论**，外加统计与扫描范围。

```json
{
  "home": "/home/wing",
  "stats": { "total": 57, "unmanaged": 30, "pending": 29, "keep": 1,
             "cleanup": 0, "excluded": 27 },
  "roots": [
    { "path": "/home/wing/Software", "label": "~/Software",
      "kind": "dir+appimage", "exists": true },
    { "path": "/home/wing/Service", "label": "~/Service",
      "kind": "dir", "exists": true }
  ],
  "warnings": [],
  "items": [
    {
      "path": "/home/wing/Software/deepseek-harness",
      "name": "deepseek-harness",
      "source": "~/Software",
      "form": "dir",
      "kind": "unmanaged",
      "reason": "pacman 不认识，也没发现其它管理器在管",
      "owner": null,
      "version": "0.1.0-rc.5",
      "versionSource": "package.json",
      "content": {
        "entries": 57,
        "sample": ["AGENTS.md", "apps", "assets", "BENCHMARK.md"],
        "allSymlinks": false,
        "looksLikeSource": true,
        "sourceMarkers": ["package.json", "tsconfig.json", "README.md"],
        "hasBinDir": false,
        "hasExe": false,
        "isVenv": false,
        "containsVenv": false
      },
      "entrypoints": [],
      "running": false,
      "verdict": null,
      "note": "",
      "projectId": null,
      "projectName": null,
      "recorded": false
    }
  ]
}
```

- `home`：家目录，供前端把绝对路径缩写成 `~/…`。
- `form` = `dir` | `file` | `exec`（`exec` = 入口目录里的可执行文件/符号链接）。
- `kind` / `owner`：见上表。
- `reason`：**归类理由的人话**，直接显示在界面上（如"内容几乎全是符号链接……"）。
- `version` / `versionSource`：版本与它的出处（`package.json` / AppImage 文件名 …）；
  推不出来时都是 `null`（**绝不执行 `<bin> --version`**）。
- `content`：目录/文件候选的**顶层快照**；`exec` 候选为 `null`。
  其中 `looksLikeSource` / `sourceMarkers` 是**弱启发式**（recall 低，见 unmanaged.md §7），
  只用于提示与排序，**不是结论**。
- `content.isVenv` / `content.containsVenv`：**本目录就是**一个 Python 虚拟环境 /
  **里面有**虚拟环境（某个子目录含 `pyvenv.cfg`；**隐藏项也算**，最常见的名字正是 `.venv`）。
  前者会直接把 `kind` 定成 `venv`，后者只是标记。见 unmanaged.md §3。
- `entrypoints`：`{path, kind, target, label}`；`kind` = `bin`（PATH 里的入口）
  或 `desktop`（`.desktop` 的 `Exec`），`target` 是解析后的真实路径/命令。
- `running`：由监听进程的 `exe` **与 `cwd`** 判定（解释型软件只能靠 `cwd`，
  见 unmanaged.md §4）。
- `recorded` = 库里有行（即 `verdict` / `note` / `projectId` 任一非空）。
- `stats.excluded` = 已被别人管着的数量（pacman / 项目 / 其它管理器 / 虚拟环境 / 入口目录）；
  `pending` = `unmanaged` 里**还没**结论的数量。
- `roots[].kind` 形如 `dir+appimage`：同一路径的多个扫描规格**合并**成一条，避免界面重复。
- 扫描耗时 ~110ms（含一次批量 `pacman -Qo`）。**大小不在这里**，见单项详情。

## GET /api/unmanaged/item?path=<绝对路径>[&size=1]

单项详情。`size=1` 时才**现场算**占用空间（`du -s --block-size=1`，
`~/flutter-sdk` 这类目录要几秒，所以默认不算）。

- `path` 不是**本次扫描到的候选** → `404`。
- 返回：

```json
{
  "item": { "path": "/home/wing/Software/Godot", "name": "Godot", "form": "dir",
            "kind": "unmanaged", "__其余字段同 inventory__": true },
  "sizeBytes": 146423808,
  "ports": [{ "port": 5180, "protocol": "tcp", "scope": "loopback" }],
  "nameClashProjects": [{ "id": 3, "name": "seer2", "path": "/home/wing/Projects/Games/seer2" }]
}
```

- `sizeBytes`：默认 `null`（界面显示"点「计算大小」"）；`size=1` 时给出字节数，
  推不出来仍是 `null`。
- `ports`：该候选的进程正在监听的端口（**按 `exe` 与 `cwd` 匹配**）。
- `nameClashProjects`：名字或目录名相同的**别的**项目 —— 提醒你别把项目与同名目录搞混
  （本机实例：项目 `seer2` 在 `~/Projects/Games/seer2`，而 `~/Software/Seer2` 是另一个东西）。

## POST /api/unmanaged/verdict

记录"要不要留"的**结论**。请求体 `{ "path": "…", "verdict": "keep" }`；
`verdict` ∈ `keep` | `cleanup` | `null`（`null` = **撤销**），其它值 → `400`。

- 返回 `{ "record": { "id": 2, "path": "…", "verdict": "keep", "note": "",
  "projectId": null, "createdAt": 1792124012499, "updatedAt": 1792124012499 } }`。
- 三项（结论 / 备注 / 归属）**全空时该行自动删除**，返回 `{ "record": null }`
  —— 所以"撤销确认"不需要单独的删除语义，也就没有 `unknown` 这种值。
- ⚠️ `cleanup` 只是记录"我确认这是残留"，**sysmgr 不会替你删文件**。

## POST /api/unmanaged/associate

记录**用途备注**与**归属项目**（省略的字段保持原值），响应同 `/verdict`（`{record}`）。

- 请求体：`{ "path": "…", "projectId": 3, "note": "2024 年下载的成品" }`。
- `projectId` 为 `null` 解除归属；项目不存在 → `400`。

## POST /api/unmanaged/register-project

把某个**目录候选**登记进 `project` 表（"这是我自己写的"），
走的是 ports 模块"采纳项目建议"的同一条既有路径。

- 请求体：`{ "path": "…", "name": "myproj", "description": "" }`（`name` 默认取目录名）。
- 成功 → `201` + `{ "project": { "id": 4, "name": "myproj", "description": "",
  "path": "…", "createdAt": …, "updatedAt": … } }`；重名 → `409`；不是目录候选 → `400`。
- 登记后该路径**立即**被归类为 `project`，自动从未托管清单退出。

## DELETE /api/unmanaged/record?path=<绝对路径>

清除该路径的记录（结论 / 备注 / 归属一起清），返回 `{ "deleted": true }`。

- **不做存在性校验**（`path` 仍需绝对、无 `..`）：给"目录已经被我删了、只剩记录"的收尾用。

---

# unmanaged-services 模块

> 一个页面回答：**`~/Service` 下有哪些 systemd 不管的常驻服务、怎么启动、在不在跑、
> 听什么端口、配置在哪、我记过没有。**
> 设计（边界、入口探测、运行态、为什么只读观察）见 [unmanaged-services.md](unmanaged-services.md)。

**只读观察**：本模块**不启停服务**、**不声明任何 `requiresRoot` 动作**；
唯一的写操作是往自己的 SQLite 记"用户知识"（用途 / 启动方式 / 归属）。

**所有路径都用查询参数传**（候选都是含 `/` 的绝对路径）。
`path` 必须**绝对**、不含 `..`、长度 ≤ 500、**当前存在且是目录**：
格式不合法 → `400`；路径不存在 / 不是目录 → `404`。

`state` 取值与含义：

| `state` | 含义 |
|---|---|
| `running` | 此刻有进程在跑（`exe` 或 `cwd` 落在服务目录内） |
| `stopped` | 没在跑，但探测到了启动入口（脚本 / 可执行 / npm 脚本 / compose 文件） |
| `unknown` | 没在跑、也没探测到启动入口 —— 需要你亲眼看看 |

## GET /api/unmanaged-services/inventory

服务清单：**实时扫描 + 现场判定 + 库里用户知识**，外加统计与扫描范围。

```json
{
  "home": "/home/wing",
  "stats": { "total": 2, "running": 0, "stopped": 2, "unknown": 0,
             "pending": 2, "recorded": 0 },
  "roots": [
    { "path": "/home/wing/Service", "label": "~/Service", "kind": "dir", "exists": true }
  ],
  "warnings": [],
  "items": [
    {
      "path": "/home/wing/Service/funasr",
      "name": "funasr",
      "state": "stopped",
      "reason": "未在运行，但探测到 1 个可能的启动入口 —— 需要时可手动启动",
      "running": false,
      "ports": [],
      "entrypoints": [
        { "path": "test_openai_api.py", "kind": "python",
          "command": "python test_openai_api.py", "likely": true }
      ],
      "sample": ["FunASR", "requirements.lock.txt", "test_openai_api.py"],
      "entries": 3,
      "runtime": { "hasVenv": true, "venvs": [".venv"] },
      "configs": [],
      "manifests": ["requirements.lock.txt"],
      "note": "",
      "startHint": "",
      "projectId": null,
      "projectName": null,
      "recorded": false
    }
  ]
}
```

- `entrypoints`：`{path, kind, command, likely}`；`kind` = `shell` | `python` | `npm` | `docker` | `exec`；
  `command` 只是**提示**（⛔ 本模块**绝不执行**任何东西），`likely` 是"名字像入口"的弱信号。
- `runtime`：`hasVenv` + `venvs`（虚拟环境相对路径）。
- `configs` / `manifests`：顶层配置文件与依赖清单（**事实**，不是结论）。
- `running` / `ports`：由监听进程的 `exe` **与 `cwd`** 判定（解释型服务只能靠 `cwd`）。
- `recorded` = 库里有行（即 `note` / `startHint` / `projectId` 任一非空）。
- `stats.pending` = 还没做任何记录的数量。**大小不在这里**，见单项详情。

## GET /api/unmanaged-services/item?path=<绝对路径>[&size=1]

单项详情。`size=1` 时才**现场算**占用空间（`du -s --block-size=1`，服务目录可能要几秒）。

- `path` 不是**本次扫描到的候选** → `404`。
- 返回 `{ "item": {…}, "sizeBytes": 6328258560, "nameClashProjects": [] }`。
- `nameClashProjects`：名字或目录名相同的**别的**项目（提醒"这服务也许就是从那个项目来的"）。

## POST /api/unmanaged-services/associate

记录**用途备注** / **启动方式** / **归属项目**（省略的字段保持原值）。

- 请求体：`{ "path": "…", "note": "ASR 服务", "startHint": "python test_openai_api.py", "projectId": 3 }`。
- 返回 `{ "record": { "id": 1, "path": "…", "note": "…", "startHint": "…",
  "projectId": null, "createdAt": …, "updatedAt": … } }`。
- 三列（备注 / 启动方式 / 归属）**全空时该行自动删除**，返回 `{ "record": null }`。
- `projectId` 为 `null` 解除归属；项目不存在 → `404`；格式不合法 → `400`。

## DELETE /api/unmanaged-services/record?path=<绝对路径>

清除该路径的记录，返回 `{ "deleted": true }`。

- **不做存在性校验**（`path` 仍需绝对）：给"目录已经被我删了、只剩记录"的收尾用。

---

# storage（磁盘 / 分区 / 挂载 / 目录占用）

只读模块，**无表、无写操作、无特权**。三个来源：`lsblk`（含**未挂载**的分区）、
`findmnt`（挂载点用量）、`du`（目录占用，**按需**）。详见 [storage.md](storage.md)。

## GET /api/storage/disks

块设备树（照 `lsblk` 的原样嵌套）+ 汇总数字。**未挂载的分区就在这里** ——
`df` 看不见它们，这是本模块存在的头号理由。

```json
{
  "devices": [
    { "name": "nvme0n1", "path": "/dev/nvme0n1", "type": "disk", "parent": null,
      "sizeBytes": 2000398934016, "fsType": null, "label": null, "partLabel": null,
      "uuid": null, "mountpoints": [], "model": "BC901 NVMe SK hynix 2048GB",
      "transport": "nvme", "rotational": false, "removable": false,
      "children": [
        { "name": "nvme0n1p2", "path": "/dev/nvme0n1p2", "type": "part",
          "parent": "/dev/nvme0n1", "sizeBytes": 303431213056, "fsType": "ext4",
          "partLabel": "data", "mountpoints": [], "children": [] }
      ] }
  ],
  "stats": { "disks": 2, "partitions": 12, "unmountedCount": 9,
             "unmountedBytes": 1871196454912, "totalDiskBytes": 3024608477184 }
}
```

- `mountpoints`：空数组 = **未挂载**；`["[SWAP]"]` = 交换区（在用）。
- `unmountedBytes` **不等于**"可用空间"：它把其它操作系统的分区（ntfs）也算在内。
  界面会按文件系统拆开展示；**代码不做判断**（见 storage.md §5）。
- 判定规则：`part` 未挂载即算；`disk` 只有**没有分区**时才算；`swap` / `loop` / `rom` 不算。

## GET /api/storage/mounts

挂载点 + 用量。

```json
{
  "items": [
    { "target": "/", "source": "/dev/nvme0n1p6", "fsType": "ext4",
      "options": "rw,relatime", "readOnly": false, "pseudo": false,
      "totalBytes": 472304377856, "usedBytes": 403438878720,
      "freeBytes": 47622299648, "usedPercent": 89.44 }
  ],
  "real": 2, "pseudo": 25
}
```

- `usedPercent` 采用与 `df`（以及 `GET /api/host` 的 `disk`）**一致**的口径：
  `used / (used + 可用)`，把 ext4 保留块排除在外。
  ⚠️ **不是** `findmnt` 自带的 `USE%`（那个按 `size` 算，本机 85% vs 90%）。
- `pseudo`：伪文件系统（`proc` / `sysfs` / `tmpfs` / `cgroup2` …）。本机 27 个挂载点里
  25 个是伪的，界面默认折叠。

## GET /api/storage/usage?path=<绝对路径>[&limit=100]

某个目录的**一层**占用。**慢**（本机 `~` 冷跑 ~27s、热跑 ~7s），**同一时刻只允许一次**。

```json
{
  "path": "/home/wing/models",
  "totalBytes": 9731018752,
  "entries": [
    { "name": "huggingface", "path": "/home/wing/models/huggingface",
      "bytes": 5501341696, "isDir": true },
    { "name": "raw", "path": "/home/wing/models/raw", "bytes": 3285487616, "isDir": true }
  ],
  "truncated": false, "partial": false,
  "note": "不跨文件系统：挂载在下面的其它分区不计入"
}
```

- `limit` 夹在 **5..500**（默认 100），按占用降序截断并置 `truncated`。
- `path` 必须**绝对、无 `..`、存在、且是目录**：否则 `400`；不存在 `404`。
- 只统计**一层**：子目录里的文件不会单独出现。
- **不跨文件系统**（`du -x`）：统计 `/` 时不会掉进挂载在下面的分区。每次都在 `note` 里说明。
- **超时（60s）不是失败**：`du` 边跑边输出，此时返回**已完成的部分**并置
  `partial: true`（界面提示"数字只是下限"）。缺合计行时用一层子项相加当合计
  （一层子项互不重叠，相加**就是**合计，不是估算）。
- 已有一次在跑时再次请求 → **`409`**。

---

# processes（本机进程）

只读模块，**无表、无写操作、无特权**。数据源是 `/proc` + `/etc/passwd`（详情另用 `ss`）。
列表一次给全量，排序 / 筛选 / 组树交给前端。详见 [processes.md](processes.md)。

## GET /api/processes/list

全机进程快照 + 汇总 + 两个排行榜。

```json
{
  "host": { "cpus": 20, "loadAvg": [1.2, 1.0, 0.9], "memTotalBytes": 8093634560,
            "uptimeSec": 1234567, "selfUid": 1000, "selfUser": "wing",
            "sampledAtMs": 1792223479879 },
  "stats": { "total": 437, "running": 1, "sleeping": 287, "zombie": 3,
             "uninterruptible": 1, "kernelThreads": 292, "users": 9 },
  "topCpu": { "pid": 1438616, "name": "node-MainThread",
              "command": "node src/index.ts", "value": 12.3 },
  "topMem": { "pid": 1373790, "name": "qoderclicn",
              "command": "/home/wing/.local/bin/qoderclicn", "value": 663420928 },
  "items": [
    { "pid": 1, "ppid": 0, "name": "systemd", "uid": 0, "user": "root",
      "state": "S", "stateLabel": "睡眠", "cpuPercent": 0.1, "memPercent": 0.13,
      "rssBytes": 10633216, "vszBytes": 121740288, "threads": 1,
      "startedAtMs": 1792100000000, "elapsedSec": 123456,
      "desc": null, "exe": null, "cwd": null,
      "cmdline": "/usr/lib/systemd/systemd --system",
      "command": "/usr/lib/systemd/systemd --system", "kernelThread": false }
  ]
}
```

- `cpuPercent` 是**进程生命周期平均**（`已消耗 CPU 秒 ÷ 已运行秒 × 100`），
  **同 `ps aux` 的默认口径**，**不是瞬时值**；多线程进程**可以 > 100%**（各线程加总）。
- `memPercent` = `rssBytes / memTotalBytes`；`rssBytes` 来自 `/proc/<pid>/status` 的 `VmRSS`。
- `kernelThread`：无 `cmdline` 且非僵尸（命令显示为 `[comm]`）。本机约**三分之二是内核线程**。
- `exe` / `cwd` 在**列表里恒为 `null`**（只在详情里读，见下）。
- `desc` 在**列表里也恒为 `null`**（只在详情里填，见下）。
- `topCpu` / `topMem` 在对应值全为 0 时为 `null`（避免显示 0% 的"冠军"）。
- `selfUid` / `selfUser` 是 sysmgr 自己所在用户，供前端"只看我的进程"。

## GET /api/processes/item?pid=<正整数>

单进程详情，比列表多出 `exe` / `cwd` / 监听端口 / 祖先链 / 直接子进程。

```json
{
  "item": { "pid": 964152, "ppid": 1, "name": "node-MainThread",
            "cpuPercent": 3.2, "kernelThread": false, "desc": null,
            "exe": "/usr/bin/node", "cwd": "/home/wing/Projects/sysmgr",
            "cmdline": "node src/index.ts", "command": "node src/index.ts" },
  "ports": [ { "port": 5180, "protocol": "tcp", "scope": "loopback" } ],
  "ancestry": [ { "pid": 1105551, "name": "systemd", "command": "/usr/lib/systemd/systemd",
                  "relation": "parent" } ],
  "children": [ { "pid": 964200, "name": "node", "command": "node worker.js",
                  "relation": "child" } ]
}
```

- `pid` 必须是 **1..4194304**（Linux `pid_max`）的整数，否则 `400`；进程不存在 → `404`。
- `desc`：**已知特殊进程的说明**，目前只有 **PID 1 `systemd`**（用户空间进程树的根）与
  **PID 2 `kthreadd`**（内核线程的祖先）；**pid 与 comm 必须同时对上**才填，否则 `null`
  （容器里 PID 1 不是 systemd 时不硬套）。**列表里恒为 `null`**（只在详情填）。
- `exe` / `cwd`：读不到（非本人进程 / 内核线程）时为 `null`——**照实留空，不猜**。
- `ports`：该 pid 正在监听的端口（复用 `ports` 模块的 `ss` 快照）；`scope` 含义见
  [ports.md](ports.md)。
- `ancestry` 从**直接父进程**一路到 init；`children` 是**直接**子进程（不是整棵子树）。
- ⚠️ 本模块**没有**任何写端点（不结束 / 不暂停进程）——见 processes.md §6。


