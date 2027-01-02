import { z } from "zod";

const AccessSchema = z.strictObject({
  open: z.boolean(),
  players: z.array(z.string().min(1)),
});
/** `null` answers as Flags does while it is down. */
const ControlSchema = z.strictObject({ access: AccessSchema.nullable() });

export type SkylandsAccess = z.infer<typeof AccessSchema>;

/**
 * The Flags snapshot, holding who may enter Skylands. Open at first, so a player needs both boss
 * kills; `admit` lists the players a spec sends there.
 */
export class SkylandsAccessFlag {
  private access: SkylandsAccess | null = { open: true, players: [] };
  private revision = 1;

  routes(): Record<string, (request: Request) => Promise<Response>> {
    return {
      "/v1/deployments/minecraft/tsmc/snapshot": (request) =>
        this.snapshot(request),
      "/v1/__control/skylands": (request) => this.control(request),
    };
  }

  private snapshot(request: Request): Promise<Response> {
    const etag = `"${this.revision.toString()}"`;
    if (this.access === null)
      return Promise.resolve(new Response("down", { status: 503 }));
    if (request.headers.get("if-none-match") === etag)
      return Promise.resolve(new Response(null, { status: 304 }));
    return Promise.resolve(
      Response.json(
        {
          deployment: "minecraft/tsmc",
          revision: this.revision,
          flags: [
            {
              type: "variant",
              key: "the-storm-skylands-access",
              value: JSON.stringify(this.access),
            },
          ],
        },
        { headers: { ETag: etag } },
      ),
    );
  }

  private async control(request: Request): Promise<Response> {
    const parsed = ControlSchema.safeParse(await request.json());
    if (!parsed.success) return new Response("invalid access", { status: 400 });
    this.access = parsed.data.access;
    this.revision += 1;
    return Response.json(parsed.data);
  }
}
