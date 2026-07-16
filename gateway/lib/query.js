'use strict';

const { RelayLogsError } = require('./errors');

const MAX_LIMIT = 2000;
const MAX_TEXT = 256;
const MAX_SELECTED_FILES = 64;

function plainText(value, label) {
  if (value == null || value === '') {
    return '';
  }
  if (typeof value !== 'string' || value.length > MAX_TEXT || /[\0\r\n\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw new RelayLogsError('query_invalid', `${label} is invalid`, 400);
  }
  return value;
}

function formatTime(epochMs, timeZone) {
  const value = Number(epochMs);
  if (!Number.isFinite(value) || value < 0) {
    throw new RelayLogsError('query_invalid', 'time range is invalid', 400);
  }
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(value));
  } catch (_error) {
    throw new RelayLogsError('catalog_invalid', 'profile timezone is invalid', 500);
  }
  const map = Object.fromEntries(parts.map(({ type, value: item }) => [type, item]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
}

function normalizeQuery(body, profile) {
  const from = Number(body?.from);
  const to = Number(body?.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) {
    throw new RelayLogsError('query_invalid', 'time range is invalid', 400);
  }
  const limit = Number(body?.limit ?? 500);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new RelayLogsError('query_invalid', `limit must be between 1 and ${MAX_LIMIT}`, 400);
  }
  return Object.freeze({
    from: formatTime(from, profile.timezone),
    to: formatTime(to, profile.timezone),
    search: plainText(body?.search, 'search'),
    requestId: plainText(body?.requestId, 'requestId'),
    limit,
  });
}

function base64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64');
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function buildRemoteScript(query, source) {
  const bases = source.paths.map(shellQuote).join(' ');
  const scanLines = source.scanLines || 200_000;
  const includeRotated = source.includeRotated === true;
  const rotationPattern = source.rotationPattern || 'timestamp';
  const compactHourFrom = query.from.replace(/[- :]/g, '').slice(0, 10);
  const compactHourTo = query.to.replace(/[- :]/g, '').slice(0, 10);
  const compactDayFrom = compactHourFrom.slice(0, 8);
  const compactDayTo = compactHourTo.slice(0, 8);
  return `#!/usr/bin/env bash
set -u
set -o pipefail
umask 077
export LC_ALL=C

nonce="\${1:-}"
case "$nonce" in
  ''|*[!a-f0-9]*) exit 15 ;;
esac
marker="__RELAY_LOGS_\${nonce}"
printf '%s_BEGIN__\\n' "$marker"

search="$(printf '%s' '${base64(query.search)}' | base64 -d)"
request_id="$(printf '%s' '${base64(query.requestId)}' | base64 -d)"
bases=(${bases})
files=()
full_scan=()
selection_overflow=0

add_file() {
  local candidate="$1"
  local mode="$2"
  local existing
  for existing in "\${files[@]:-}"; do
    if [ "$existing" = "$candidate" ]; then
      return
    fi
  done
  if [ "\${#files[@]}" -ge '${MAX_SELECTED_FILES}' ]; then
    selection_overflow=1
    return
  fi
  files+=("$candidate")
  full_scan+=("$mode")
}

for base in "\${bases[@]}"; do
  latest_rotation=""
  added_after_to=0
  if [ '${includeRotated ? '1' : '0'}' -eq 1 ]; then
    case '${rotationPattern}' in
      timestamp)
        for candidate in "$base".????-??-??_??:??:??; do
          if [ ! -f "$candidate" ] || [ ! -r "$candidate" ]; then
            continue
          fi
          suffix="\${candidate#"$base".}"
          case "$suffix" in
            ????-??-??_??:??:??) ;;
            *) continue ;;
          esac
          rotation_time="\${suffix/_/ }"
          latest_rotation="$rotation_time"
          if [[ "$rotation_time" < '${query.from}' ]]; then
            continue
          fi
          if [[ "$rotation_time" > '${query.to}' ]]; then
            if [ "$added_after_to" -eq 0 ]; then
              add_file "$candidate" 1
              added_after_to=1
            fi
            continue
          fi
          add_file "$candidate" 1
        done
        ;;
      compact-hour)
        for candidate in "$base".??????????; do
          if [ ! -f "$candidate" ] || [ ! -r "$candidate" ]; then
            continue
          fi
          suffix="\${candidate#"$base".}"
          case "$suffix" in
            [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
            *) continue ;;
          esac
          latest_rotation="$suffix"
          if [[ "$suffix" < '${compactHourFrom}' ]] || [[ "$suffix" > '${compactHourTo}' ]]; then
            continue
          fi
          add_file "$candidate" 1
        done
        ;;
      compact-day)
        for candidate in "$base".????????; do
          if [ ! -f "$candidate" ] || [ ! -r "$candidate" ]; then
            continue
          fi
          suffix="\${candidate#"$base".}"
          case "$suffix" in
            [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
            *) continue ;;
          esac
          latest_rotation="$suffix"
          if [[ "$suffix" < '${compactDayFrom}' ]] || [[ "$suffix" > '${compactDayTo}' ]]; then
            continue
          fi
          add_file "$candidate" 1
        done
        ;;
    esac
  fi
  if [ -f "$base" ] && [ -r "$base" ]; then
    case '${rotationPattern}' in
      timestamp)
        if [ -z "$latest_rotation" ] || [[ '${query.to}' > "$latest_rotation" ]] || [ '${query.to}' = "$latest_rotation" ]; then
          add_file "$base" 0
        fi
        ;;
      compact-hour)
        if [ -z "$latest_rotation" ] || [[ '${compactHourTo}' > "$latest_rotation" ]] || [ '${compactHourTo}' = "$latest_rotation" ]; then
          add_file "$base" 0
        fi
        ;;
      compact-day)
        if [ -z "$latest_rotation" ] || [[ '${compactDayTo}' > "$latest_rotation" ]] || [ '${compactDayTo}' = "$latest_rotation" ]; then
          add_file "$base" 0
        fi
        ;;
    esac
  fi
done

status=0
if [ "$selection_overflow" -eq 1 ]; then
  status=3
elif [ "\${#files[@]}" -eq 0 ]; then
  status=2
else
  # Raw application logs can contain terminal control bytes and can be several
  # hundred KB even after LIMIT. Compress and ASCII-armour the payload before
  # it crosses the CNAP/SSH/Relay PTY; the framing markers stay plain text.
  printf '__RELAY_LOGS_PAYLOAD_GZIP_BASE64__\\n'
  stream_file() {
    local file="$1"
    local mode="$2"
    local rc
    if [ "$mode" -eq 1 ] && [ -n "$request_id" ]; then
      grep -F -- "$request_id" "$file"
      rc=$?
      [ "$rc" -eq 0 ] || [ "$rc" -eq 1 ]
    elif [ "$mode" -eq 1 ] && [ -n "$search" ]; then
      grep -F -- "$search" "$file"
      rc=$?
      [ "$rc" -eq 0 ] || [ "$rc" -eq 1 ]
    else
      tail -n '${scanLines}' -- "$file"
    fi
  }
  {
    index=0
    for file in "\${files[@]}"; do
      mode="\${full_scan[$index]}"
      FROM='${query.from}' TO='${query.to}' SEARCH="$search" REQUEST_ID="$request_id" \\
      LIMIT='${query.limit}' FILE_NAME="$file" \\
      awk '
        BEGIN {
          from = ENVIRON["FROM"]
          to = ENVIRON["TO"]
          search = ENVIRON["SEARCH"]
          request_id = ENVIRON["REQUEST_ID"]
          limit = ENVIRON["LIMIT"] + 0
          file_name = ENVIRON["FILE_NAME"]
        }
        {
          if (!match($0, /[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]/)) next
          timestamp = substr($0, RSTART, 19)
          if (timestamp < from || timestamp > to) next
          if (search != "" && index($0, search) == 0) next
          if (request_id != "" && index($0, request_id) == 0) next
          slot = matched % limit
          rows[slot] = $0
          matched++
        }
        END {
          first = matched > limit ? matched - limit : 0
          for (i = first; i < matched; i++) print file_name "\\t" rows[i % limit]
        }
      ' < <(stream_file "$file" "$mode") || exit $?
      index=$((index + 1))
    done
  } | tail -n '${query.limit}' | gzip -c | base64 || status=$?
fi

unset search request_id
printf '\\n%s_END__\\n' "$marker"
if [ "$status" -eq 0 ]; then
  printf '%s_STATUS__OK\\n' "$marker"
else
  printf '%s_STATUS__REMOTE_ERROR\\n' "$marker"
fi
`;
}

module.exports = { MAX_LIMIT, MAX_SELECTED_FILES, buildRemoteScript, formatTime, normalizeQuery, shellQuote };
