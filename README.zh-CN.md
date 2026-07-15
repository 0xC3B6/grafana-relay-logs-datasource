# Grafana Relay Logs

[English](README.md)

Relay Logs 是一个本地 Grafana 日志数据源，用于查询只能通过交互式 Relay 终端和 SSH 访问的服务日志。它会为每个 profile 维护一条持久 Relay/SSH 会话，连续查询会复用会话，空闲一小时后自动回收。

MVP 定位是“按需远程查日志”，不会采集、索引或在本地持久化公司日志。

## 已支持

- 使用 Grafana Explore 的时间范围、日志级别、详情、高亮和表格视图。
- 按环境、服务、当前 Running Pod 和日志源选择查询目标。
- CNAP Pod 动态发现，Pod 列表使用 15 秒短缓存。
- 普通文本和 Request ID 筛选。
- Relay/SSH 持久会话，一小时空闲回收。
- 自动跳过不存在或不可读的日志文件。
- 查询条数、超时和结果大小限制。
- 浏览器不能传入任意 Shell 命令；远端命令只能由本地目录和已校验字段生成。

## 链路

```text
Grafana Explore
  -> Grafana 数据代理
  -> Mac 上的 Relay Logs 网关
  -> 持久 Relay 会话
  -> SSH 目标机
  -> 可选的 CNAP Pod 动态发现和 cnap exec
  -> 只读 awk 扫描目录中配置的日志文件
```

## 本地启动

需要 Node.js 22 或更高版本、Docker Desktop、`expect`、公司 Relay 客户端，以及有效的 Relay/SSH 权限。

1. 安装依赖：

   ```bash
   npm ci
   ```

2. 创建本地私有目录配置。填好的文件禁止提交：

   ```bash
   mkdir -p .local
   cp config/catalog.example.json .local/catalog.json
   chmod 600 .local/catalog.json
   ```

3. 编辑 `.local/catalog.json`。密码字段只填写环境变量名；如果 SSH 或 Relay 需要密码，在启动终端中导出对应环境变量。

   本地运行文件与仓库示例的对应关系：

   | 本地运行文件 | 仓库示例 | 用途 |
   | --- | --- | --- |
   | `.local/catalog.json` | `config/catalog.example.json` | `npm run local` 和 `npm run local:lite` 默认读取的目录。 |
   | `.local/api-token` | `config/api-token.example` | 由启动器自动生成；示例只展示单行格式，不要复制示例值使用。 |
   | `.env` | `.env.example` | 可选的密码环境变量。复制并替换占位符后，启动前执行 `set -a; source .env; set +a`。 |
   | `config/catalog.json` | `config/catalog.example.json` | 可选备用目录，仅在显式设置 `RELAY_LOGS_CATALOG` 时使用。 |

   以上四个真实运行文件都会被 Git 忽略，示例文件中禁止填写真实密码。

4. 日常查询使用轻量模式，只启动网关和 Grafana：

   ```bash
   npm run local:lite
   ```

   轻量模式会先执行一次生产构建，随后不再保留 Webpack 监听进程，并关闭 Grafana 的详细调试日志、告警、使用分析、版本检查和 News Feed；Explore、Relay Logs 数据源和查询历史仍然可用。开发插件、需要热更新时再使用：

   ```bash
   npm run local
   ```

   两种模式都会生成仅用于本机的临时 API token，并自动配置 Grafana 数据源。token 和真实目录都保存在被 Git 忽略的 `.local/` 中。

5. 打开 <http://127.0.0.1:3000/explore>，选择 **Relay Logs**，再选择环境/服务和日志源。第一次查询可能触发一次 Relay 身份认证，之后会复用同一会话。

## 配置原则

- 一个 profile 对应一个 Relay/SSH 入口；CNAP profile 通过 `discovery` 配置账号、环境、集群、应用和容器。
- 网关在 Relay/SSH 后执行 `cnap get pod -o json`，只向 UI 返回匹配应用且处于 Running 状态的 Pod。
- 网关为发现操作和当前选择的 Pod 分别维护持久会话；首次进入 Pod 后，连续查询会复用容器 Shell。
- 重新选择查询目标或重新打开页面时会刷新 Pod 下拉框；Pod 列表只保留 15 秒短缓存。
- ADAS 高防等固定物理机无需 `discovery`，仍使用静态 profile。
- 一个 profile 可以配置多个日志源，例如 PHP meta、Go meta 或 engine 日志。
- 每个日志源只允许配置绝对路径；文件不存在时会跳过，不会把错误文本混进日志结果。
- 查询器支持 ADAS 管道日志、WAF Go 前缀日志，以及 WAF PHP 的“级别 + 时间 + 管道字段”日志。
- 轮转日志设置 `includeRotated: true`，并按命名方式选择 `rotationPattern`：`timestamp`（默认，对应 `.YYYY-MM-DD_HH:MM:SS`）、`compact-hour`（对应 `.YYYYMMDDHH`）或 `compact-day`（对应 `.YYYYMMDD`）。网关会按 Grafana 时间范围只选择可能命中的轮转文件；关键词和 Request ID 查询会先用远端固定字符串 `grep` 过滤。
- 当前文件和未填写关键词的历史查询默认只扫描末尾 20 万行，可通过 `scanLines` 调整；单次查询最多选择 64 个文件，跨度过大时应缩短 Grafana 时间范围。
- `relayPasswordEnv` 和 `sshPasswordEnv` 保存的是环境变量名，不是密码。
- 固定的非 CNAP 二级 Shell 仍可使用 `entryCommand` 和 `entryPrompt`，但不能和 `discovery` 同时配置。
- 完整占位示例见 [`config/catalog.example.json`](config/catalog.example.json)。

## 验证

```bash
npm run typecheck
npm run lint
npm run build
npm run test:ci
```

## MVP 暂不支持

- 静态主机自动发现，以及当前三种格式以外的日志轮转命名。
- 除 ADAS 管道、WAF Go 前缀和 WAF PHP 前缀管道格式以外的日志解析器。
- 跨环境或跨 Pod 聚合查询、实时 tail、上下文展开和本地日志持久化。
- 像 Loki 一样的索引检索；时间跨度过大的查询仍需要远端扫描文件。
