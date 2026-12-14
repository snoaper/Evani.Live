export function maskOf(value: string): string {
  return value.length >= 16 ? `••••${value.slice(-4)}` : '••••'
}
