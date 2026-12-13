export function attachCommand(address: string): string {
  return /^block:[a-f0-9-]{36}$/.test(address)
    ? `rex block focus -s ${address} ${address}`
    : `hc attach ${address}`;
}
