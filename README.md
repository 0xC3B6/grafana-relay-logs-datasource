# Relay Logs for Grafana

[简体中文](README.zh-CN.md)

Relay Logs is a local Grafana data source for searching service logs that are only reachable through an interactive Relay shell and SSH. It keeps one Relay/SSH session per configured profile, reuses it for queries, and retires idle sessions after one hour.

The MVP is intentionally an on-demand viewer. It does not ingest, index, or persist remote log contents.

## Features

- Grafana Explore time range, log levels, details, highlighting, and table view.
- Cascading project/service/environment/runtime/host-or-Pod/log selectors backed by a local catalog.
- `All` at every level below project, with cross-profile, cross-environment, cross-runtime, multi-Pod, and multi-log aggregation.
- Dynamic CNAP Pod discovery with a short-lived 15-second discovery cache.
- Plain-text and request-ID filters.
- Persistent Relay/SSH sessions with a one-hour idle timeout.
- Missing files are skipped, which supports optional or rotated log files.
- Query limits, timeouts, response-size limits, and local input validation.
- No arbitrary shell commands from the browser. Remote commands are generated from catalog paths and validated query fields.

## Architecture

```text
Grafana Explore
  -> Grafana data proxy
  -> local Relay Logs gateway
  -> persistent interactive Relay session
  -> SSH target
  -> optional dynamic CNAP Pod discovery and cnap exec
  -> read-only awk scan of configured log files
```

An exact single-Pod query keeps using that Pod's persistent shell. An aggregate CNAP query reuses one Relay/SSH
control session and executes a read-only one-shot command in every matching Running Pod, so it does not open a new
Relay login for every Pod.

## Local quick start

Requirements: Node.js 22 or newer, Docker Desktop, `expect`, the company Relay client, and valid Relay/SSH access.

1. Install dependencies:

   ```bash
   npm ci
   ```

2. Create a private local catalog. Never commit the populated file:

   ```bash
   mkdir -p .local
   cp config/catalog.example.json .local/catalog.json
   chmod 600 .local/catalog.json
   ```

3. Edit `.local/catalog.json`. Store only environment-variable names in `relayPasswordEnv` and `sshPasswordEnv`; export the actual passwords in the shell if password authentication is required.

   Local runtime files and their committed examples are:

   | Local runtime file | Committed example | Usage |
   | --- | --- | --- |
   | `.local/catalog.json` | `config/catalog.example.json` | Default catalog used by `npm run local` and `npm run local:lite`. |
   | `.local/api-token` | `config/api-token.example` | Generated automatically by the launcher. The example documents the one-line format only; do not copy its value. |
   | `.env` | `.env.example` | Optional credentials. Copy it, replace placeholders, then run `set -a; source .env; set +a` before starting. |
   | `config/catalog.json` | `config/catalog.example.json` | Optional alternate catalog; use it only when explicitly setting `RELAY_LOGS_CATALOG`. |

   All four runtime files are ignored by Git. Never put real credentials into an example file.

4. For daily use, start the gateway and Grafana in lightweight mode:

   ```bash
   npm run local:lite
   ```

   This performs one production build and then runs only the gateway and Grafana. It disables the Webpack watcher, verbose Grafana logging, alerting, usage analytics, and update/news checks. Explore, the Relay Logs data source, and query history remain available. When developing the plugin, use the hot-reload mode instead:

   ```bash
   npm run local
   ```

   Both modes create a private local API token, provision the Grafana data source, and open the gateway to Docker with token authentication. The token and populated catalog remain under ignored `.local/` files.

5. Open <http://127.0.0.1:3000/explore>, select **Relay Logs**, choose a configured target and log source, then run the query. The first query may request Relay authentication; later queries reuse the same session.

## Aggregate queries

Project is always explicit. Every lower selector offers `All`: service, environment, runtime, host/Pod, and log. The
selected level defines the scope, and `All` fans out to all configured descendants. For example, WAF / bss-meta /
dev / CNAP / All Running Pods / Service logs searches that source in every current Running Pod; WAF / All services /
All environments / All runtimes / All hosts and Pods / All logs searches the whole configured WAF subtree.

Results are merged by timestamp, deduplicated, and then one global limit is applied. A partial target failure does not
discard successful results; aggregate statistics report attempted, successful, and failed targets. To bound remote
work, one aggregate query is limited to 24 leaf targets and 1,000 returned lines. Narrow the scope or choose one log
source if that guard is reached.

## Catalog

Each profile describes one Relay/SSH target and one or more named log sources. A CNAP profile also declares a
`discovery` block; the UI lists its current Running Pods and queries the selected Pod. A log source contains exact
absolute paths; unreadable or missing paths are ignored.

```json
{
  "version": 1,
  "profiles": {
    "service-dev-cnap": {
      "label": "Service dev CNAP",
      "project": "project-name",
      "projectLabel": "Project name",
      "environment": "dev",
      "service": "service-name",
      "runtime": "cnap",
      "runtimeLabel": "CNAP",
      "instanceLabel": "Service dev CNAP",
      "relayCommand": "/path/to/relay-cli",
      "relayArgs": ["login", "-u", "your-user"],
      "relayPrompt": "RELAY> \\$",
      "relayPasswordEnv": "RELAY_LOGS_RELAY_PASSWORD",
      "sshTarget": "reader@sandbox.example.invalid",
      "sshPrompt": "[$#] $",
      "sshPasswordEnv": "RELAY_LOGS_SSH_PASSWORD",
      "discovery": {
        "type": "cnap",
        "account": "your-account",
        "environment": "dev",
        "cluster": "your-cluster",
        "application": "service-meta",
        "container": "service-meta"
      },
      "timezone": "Asia/Shanghai",
      "utcOffsetMinutes": 480,
      "sources": [
        {
          "id": "application",
          "label": "Application logs",
          "scanLines": 200000,
          "includeRotated": true,
          "rotationPattern": "compact-hour",
          "paths": ["/srv/example/log/application.log"]
        }
      ]
    }
  }
}
```

## Gateway-only development

The gateway defaults to loopback and does not require a token there:

```bash
RELAY_LOGS_CATALOG="$PWD/.local/catalog.json" npm run gateway
curl http://127.0.0.1:4319/health
```

Binding outside loopback requires `RELAY_LOGS_API_TOKEN`. This is used by the Docker development launcher because Grafana reaches the macOS host through `host.docker.internal`.

For CNAP, prefer the structured `discovery` block. The gateway runs `cnap get pod -o json` behind Relay/SSH, filters
the configured application prefix to Running Pods, and keeps a discovery session plus a persistent query session for
each exactly selected Pod. Aggregate queries reuse a shared Relay/SSH control session and run read-only one-shot
commands in matching Pods. `entryCommand` and `entryPrompt` remain available for fixed non-CNAP shells, but cannot be
combined with `discovery`.

## Verification

```bash
npm run typecheck
npm run lint
npm run build
npm run test:ci
```

## Rotated logs

Set `includeRotated` to `true` and choose the matching `rotationPattern`. Supported values are `timestamp` for
`application.log.2026-07-15_12:00:01` (the default), `compact-hour` for `application.log.2026071512`, and
`compact-day` for `application.log.20260715`. The gateway selects only the rotated files that can cover the Grafana
time range, plus the current file when applicable. Keyword and request-ID searches use fixed-string `grep` before
parsing historical files, so the gateway does not run the slower parser over every line.

At most 64 files can be selected by one query. Use a narrower Grafana time range if that guard is reached.

## MVP limitations

- Running CNAP Pods are discovered dynamically. Static host discovery is not included yet.
- ADAS pipe logs, WAF Go prefixed logs, and WAF PHP prefixed pipe logs are parsed. Other formats need dedicated parsers.
- Current files and unfiltered historical queries are bounded by `scanLines` (200,000 by default). Keyword/request-ID
  searches scan the selected historical files with fixed-string `grep` first.
- No live tailing, log context, or local log persistence.
