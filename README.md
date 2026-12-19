# dsh-mcp-router

给 [DeepSeek Harness](https://github.com/deepseek-ai) 用的 MCP server 场景化自动开关插件（bundle 包）。

## 它解决什么

MCP server 只要处于开启状态，它的工具定义就会计入每一轮请求的上下文。装了一堆 MCP（Aseprite、Blockbench、MC 模组、逆向、Frida…）却全开着时，哪怕只是发一句"你好"，也会白白带上一大堆用不到的工具定义，既烧 token 又容易让模型分心。

这个插件按当前对话的场景，自动只开相关的 MCP server，并在闲置后关掉：

- 每个真实的用户消息轮次，先用内置领域关键词把候选 server 限定到命中领域的几个；纯英文/数字关键词按整词匹配（避免 `ida` 误中 `valid` 这类子串）；
- 自动跳过后台记忆工作台/子代理的提示（如 `dsh-auto-memory` 以「【后台子代理行为约束…」或「【记忆中枢…」开头的提示），避免整理日志内容误触发全局开关；
- 关键词没有命中就不调用路由模型，避免闲聊也烧一次请求；
- 命中后才调用配置的模型（默认 `deepseek-account/deepseek-flash`）从候选里最多挑 `maxServers`（默认 3）个；
- 大工具集 MCP（`confirmEnableServers` 默认 `['rea', 'frida']`）命中关键词时不会自动开启，只注入提示让助手询问用户是否手动开启；同一会话里同一个 server 只提示一次；
- 直接修改 `$DSH_HOME/mcp-servers.json` 的 `enabled`，由 dsh-mcp-manager 热同步连接/断开；
- 自动开启的 server 满足任一条件会自动关闭：连续 `idleRounds`（默认 5）个用户轮次未命中；或对话结束后 `inactivityMs`（默认 120000 毫秒）内无新活动；
- **用户手动开启的 server 不会被自动关闭**。如果它和当前对话场景不匹配，插件会注入提示，让助手在回复里问用户要不要关掉；用户确认后，助手可调用 `mcp_router_set_enabled` 工具关闭；
- 纯问候/闲聊跳过路由模型，但手动 server 的不匹配提示仍会出现；
- 路由模型调用失败时退回关键词候选；
- 检测到 `mcp-servers.json` 被插件外部改动（例如你在 UI 里手动开关）时，会清空插件的 auto 归属记录，把当前开启的 server 按手动服务器处理；
- 首次启动会自动创建 `mcp-routes.json`；发现新的非内置 MCP server 时，先用名称/启动参数生成本地兜底关键词，再后台调用配置的模型生成 10+ 个关键词和描述并原子写回（内置 server 直接用内置表，不额外烧模型调用）；
- 你手写的 routes 条目（没有 `source: auto/heuristic` 标记）不会被自动生成覆盖。

## 安装

在 DSH 的 desktop profile 目录（Windows 通常是 `%USERPROFILE%\.dsh\profiles\desktop`）中：

```bash
pnpm add file:C:/path/to/dsh-mcp-router
```

然后：

1. 把 `"dsh-mcp-router"` 加进 `package.json` 的 `dsh.profile.bundles` 数组；
2. 在 profile 目录执行 `pnpm install`；
3. 完全重启 DSH，在「插件管理 → 已安装插件」中可以看到并开关它。

> 本仓库是标准 bundle 包：`package.json` 里声明 `dsh.bundle.patch` 指向 `cordis.patch.yml`。
>
> 注意：`file:` 依赖在 profile 的 `node_modules` 下是复制目录，不是软链。改完插件源码后要在 profile 目录重新 `pnpm install`，否则 DSH 仍会加载旧副本；然后完全重启 DSH。

## 配置

在 bundle 的 `cordis.patch.yml`（或 profile 的 `cordis.patch.yml`）里覆盖：

```yaml
config:
  enabled: true
  provider: deepseek-account   # 路由用的 provider
  model: deepseek-flash        # 路由用的模型
  maxServers: 3                # 每次最多自动开启几个 server
  idleRounds: 5                # 自动开启的 server 连续多少轮未命中后关闭
  inactivityMs: 120000         # 空闲多少毫秒后关闭所有自动开启的 server
  confirmEnableServers: ['rea', 'frida']  # 这些 server 命中后只提示询问用户，不自动开
  routerTimeoutMs: 15000
  autoGenerateKeywords: true   # 新 MCP 自动调用模型生成关键词
  keywordTimeoutMs: 15000
  # 默认路径，一般不用改
  # mcpConfigPath: '~/.dsh/mcp-servers.json'
  # statePath: '~/.dsh/mcp-router-state.json'
  # routesPath: '~/.dsh/mcp-routes.json'
```

字段说明：
- `maxServers`：路由模型每轮最多自动开启的 server 数。
- `idleRounds`：按用户轮次计算的闲置关闭阈值；只影响自动开启的 server。
- `inactivityMs`：所有已跟踪的 agent 都空闲一段时间后，关闭自动开启的 server；手动开启的 server 不受影响。
- `confirmEnableServers`：工具定义特别大、不适合自动开启的 server 名单；关键词命中时只注入提示，由助手询问用户后手动开。默认 `['rea', 'frida']`，设 `[]` 可关闭此行为。
- `autoGenerateKeywords`：发现新的非内置 MCP server 时，是否后台调用模型生成关键词/描述（默认 `true`）。
- `keywordTimeoutMs`：生成关键词的模型调用超时时间。
- `routesPath`：关键词表，首次启动若不存在会自动创建为 `{ "servers": [] }`。可以按 `{ "servers": [{ "serverName": "...", "description": "...", "keywords": ["..."] }] }` 手写条目；带 `source: auto/heuristic` 的条目由插件维护，其余条目视为手写并保留。
- `mcp-servers.json`（`mcpConfigPath`）和 state（`statePath`）默认在 `~/.dsh/` 下。

## 内置领域

插件内置了以下 server 的关键词与描述（没有配置 `routesPath` 时也能路由）：

- `aseprite_ai`：像素画、精灵图、动画帧、调色板等；
- `blockbench-mcp`：Blockbench、方块模型、3D 建模、UV 展开、贴图画笔等；
- `besson-tutorials`：北山教程站、MC 模组教程查询等；
- `minecraft-modding`：Minecraft、NeoForge/Fabric/Forge、模组开发、方块、物品、实体、注册表、生物群系、附魔、粒子、战利品表、配方等；
- `rea`：逆向工程、反编译、反汇编、二进制/APK 分析等；
- `frida`：Frida、动态插桩、Hook、脱壳、抓包、SSL pinning 等。

新增非内置 server 时插件会自动在 `~/.dsh/mcp-routes.json` 创建条目并后台生成关键词，也可以手动补充描述/关键词；手写条目（无 `source` 标记）会被保留，不会被自动生成覆盖。

## 注意事项 / 免责声明

- **不需要在消息里提"MCP"**：路由看的是用户消息里的任务领域关键词，不提 MCP 也会自动开启对应 server；提了 MCP 也不保证会开。
- `mcp-servers.json` 是**全局配置**，开关某个 server 会断开或重连**所有会话**的该 server；自动路由也是全局生效的。
- **手动开启的 server 不自动关闭**；提醒助手询问用户是否关闭的提示是注入到对话里的一行消息，不是图形弹窗。`state` 里的 `manualWarned` 是全局记录，同一个 server 提醒过一次后，在其它对话里不会重复提醒（直到它被关闭/匹配后清除或重启重置）。
- 当前没有按会话隔离提醒；需要每个新会话都问一次的话属于后续可改进项。
- 路由模型失败、超时或返回无法解析时，会自动退回关键词候选，宁可多开也不漏开。
- **代码全部由 AI 生成**（DeepSeek Harness + deepseek-flash），人工只做了需求、审查和试用。不保证无 bug，也不保证兼容 DSH 的任何未来版本。
- 它依赖 DSH 内部实现（`agent/pre-step` 事件、`decision.messages` 注入、`llm.stream`、`ctx.tools.register`、dsh-mcp-manager 对 `mcp-servers.json` 的热同步等），DSH 升级后可能失效。
- 目前只在 Windows + DSH desktop 0.2.2-rc.5 上实测过。
- **谁爱用谁用**，不提供任何担保。出问题自己看源码，或者直接删掉插件。

## 文件

- `index.mjs`：入口，注册事件、工具与闲置计时器
- `lib/config.mjs`：默认配置、上下文读写、原子写入、配置外部变更检测
- `lib/text.mjs`：用户消息提取与问候判断
- `lib/llm.mjs`：流式模型调用与 JSON 解析
- `lib/catalog.mjs`：内置表、routes 读取、关键词预筛与 server 元数据脱敏
- `lib/auto-routes.mjs`：routes 自动初始化 + 后台模型生成关键词
- `lib/state.mjs`：auto/manual 状态与路由落盘
- `cordis.patch.yml` / `package.json` / `README.md`：bundle 声明与说明（源码主要函数均带中文 JSDoc 功能注释）

## 路由模型选择

插件详情页（插件管理页打开本插件）里有一块「路由模型」卡片：下拉框列出 DSH 本地配置中的模型（按 provider 分组，含官方与自定义 provider），保存后写入 `~/.dsh/dsh-mcp-router.json`（`{ "provider": "...", "model": "..." }`），路由判断与关键词生成共用该模型，下次调用立即生效。

模型调用失败时按顺序兜底：所选模型 → 官方 `deepseek-account/deepseek-flash` → `cordis.patch.yml` 配置的默认 → 其他本地模型 → 关键词兜底；发生回退或全部失败时会在对话里注入一条提示，提醒用户到插件页调整模型。

## 版本

0.5.0
