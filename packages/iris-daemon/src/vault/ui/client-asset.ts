declare const IRIS_VAULT_CLIENT_JS: string | undefined;

export function getVaultClientJs(): string {
  return typeof IRIS_VAULT_CLIENT_JS === "string" ? IRIS_VAULT_CLIENT_JS : "";
}
