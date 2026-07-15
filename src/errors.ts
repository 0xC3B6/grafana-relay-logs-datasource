type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === 'object' ? (value as UnknownRecord) : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function relayErrorMessage(error: unknown, fallback = 'Relay Logs query failed'): string {
  const root = asRecord(error);
  const data = asRecord(root?.data);
  const structured = asRecord(data?.error ?? root?.error);
  const code = nonEmptyString(structured?.code);
  const structuredMessage = nonEmptyString(structured?.message);

  if (structuredMessage) {
    return code ? `${code}: ${structuredMessage}` : structuredMessage;
  }

  const message =
    nonEmptyString(data?.message) ??
    nonEmptyString(root?.message) ??
    nonEmptyString(root?.statusText) ??
    nonEmptyString(error);
  return message || fallback;
}
