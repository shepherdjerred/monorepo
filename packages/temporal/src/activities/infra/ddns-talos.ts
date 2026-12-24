import { PROD_NODE_INTERNAL_IP } from "homelab/src/node-addresses.ts";
import { z } from "zod/v4";
import { splitJsonDocuments } from "#activities/ops/talos.ts";

const Address = z.object({
  spec: z.object({
    address: z.string(),
    family: z.string(),
    linkName: z.string(),
    flags: z.string(),
  }),
});
const Route = z.object({
  spec: z.object({
    dst: z.string(),
    family: z.string(),
    outLinkName: z.string(),
    table: z.string(),
    type: z.string(),
  }),
});
const Ipv6Cidr = z.cidrv6();

async function readTalos(resource: string): Promise<unknown[]> {
  const child = Bun.spawn(
    [
      "talosctl",
      "--nodes",
      PROD_NODE_INTERNAL_IP,
      "get",
      resource,
      "-o",
      "json",
    ],
    { stdout: "pipe", stderr: "pipe", env: Bun.env, windowsHide: true },
  );
  const timeout = setTimeout(() => {
    child.kill();
  }, 15_000);
  try {
    const [output, error, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exit !== 0)
      throw new Error(`Talos ${resource} failed: ${error.slice(0, 300)}`);
    const documents = splitJsonDocuments(output);
    if (documents.length === 0)
      throw new Error(`Talos returned no ${resource}`);
    return documents;
  } finally {
    clearTimeout(timeout);
  }
}

export function selectNodeIpv6(
  addressDocs: unknown[],
  routeDocs: unknown[],
): string | null {
  if (addressDocs.length === 0 || routeDocs.length === 0)
    throw new Error("Empty Talos network inventory");
  const addresses = addressDocs.map((d) => Address.parse(d).spec);
  const routes = routeDocs.map((d) => Route.parse(d).spec);
  if (!addresses.some((a) => a.linkName === "eno1"))
    throw new Error("Torvalds LAN interface missing from Talos inventory");
  const lanIpv6 = addresses.filter(
    (a) => a.family === "inet6" && a.linkName === "eno1",
  );
  if (lanIpv6.some((a) => !Ipv6Cidr.safeParse(a.address).success)) {
    throw new Error("Malformed IPv6 address in Torvalds LAN inventory");
  }
  if (lanIpv6.some((a) => /tentative|dadfailed/i.test(a.flags))) {
    throw new Error("Torvalds IPv6 address assignment is incomplete");
  }
  const candidates = lanIpv6
    .filter((a) => {
      const ip = a.address.split("/")[0] ?? "";
      const first = Number.parseInt(ip.split(":")[0] ?? "", 16);
      return (
        first >= 0x20_00 &&
        first <= 0x3f_ff &&
        !/^2001:db8:/i.test(ip) &&
        !/tentative|deprecated|dadfailed/i.test(a.flags)
      );
    })
    .map((a) => a.address.split("/")[0] ?? "");
  const hasDefault = routes.some(
    (r) =>
      r.family === "inet6" &&
      (r.dst === "::/0" || r.dst === "") &&
      r.outLinkName === "eno1" &&
      r.table === "main" &&
      r.type === "unicast",
  );
  if (!hasDefault && candidates.length === 0) return null;
  if (!hasDefault || candidates.length !== 1)
    throw new Error("Ambiguous or incomplete public IPv6 state on Torvalds");
  return candidates[0] ?? null;
}

export async function readNodeIpv6(): Promise<string | null> {
  const [addresses, routes] = await Promise.all([
    readTalos("addresses"),
    readTalos("routes"),
  ]);
  return selectNodeIpv6(addresses, routes);
}
