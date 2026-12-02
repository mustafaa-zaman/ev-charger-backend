// Names and image URLs are display data, never identity or authorization data.
const control = /[\p{Cc}\p{Cf}]/u;

export function displayName(value: unknown, maxLength = 100): string | undefined {
  if (typeof value !== 'string' || control.test(value)) return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

export function httpsProfileImageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || control.test(value)) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password
      ? trimmed : undefined;
  } catch {
    return undefined;
  }
}
