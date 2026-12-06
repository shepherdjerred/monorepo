export type HaCredentials = {
  baseUrl: string;
  token: string;
};

export function readHaCredentials(): HaCredentials {
  const baseUrl = Bun.env["HA_URL"];
  const token = Bun.env["HA_TOKEN"];
  if (baseUrl === undefined || baseUrl === "") {
    throw new Error("HA_URL environment variable is required");
  }
  if (token === undefined || token === "") {
    throw new Error("HA_TOKEN environment variable is required");
  }
  return { baseUrl, token };
}
