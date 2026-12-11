/** Both the app and guide build must fail closed if the proxy is not configured. */
export function usageKey(key: string | undefined, host: string | undefined): string | undefined {
  return key?.trim().startsWith('phc_') && host?.trim() === 'https://yes.salnikov.no'
    ? key.trim()
    : undefined;
}
