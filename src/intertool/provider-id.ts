/** The built-in terminal provider. The legacy id is only an input spelling. */
export const HERDR_CORE_PROVIDER_ID = "herdr-core";
const LEGACY_PROVIDER_ID = "hc-local";

/** Old records without provider metadata are always hc, never the new default. */
export function selectedLocalBackend(backend: { id?: string } | undefined, record: { provider?: string }) {
  return (canonicalProviderId(record.provider) ?? HERDR_CORE_PROVIDER_ID) === (backend?.id ?? HERDR_CORE_PROVIDER_ID);
}

export function canonicalProviderId(id: string | undefined): string | undefined {
  return id === LEGACY_PROVIDER_ID ? HERDR_CORE_PROVIDER_ID : id;
}
