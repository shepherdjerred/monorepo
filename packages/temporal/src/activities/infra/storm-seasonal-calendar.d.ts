// The worker bundles this asset with Bun's text loader, bypassing the YAML loader.
declare module "@shepherdjerred/the-storm/server/owned/plugins/TheStorm/seasonal.yml" {
  const text: string;
  export default text;
}
