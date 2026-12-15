export function attachCommand(address: string): string {
  if (/^paseo:[a-f0-9-]{36}$/.test(address)) return `Open the workspace terminal in Paseo (${address.slice(6)})`;
  return /^block:[a-f0-9-]{36}$/.test(address)
    ? `rex block focus -s ${address} ${address}`
    : `hc attach ${address}`;
}
