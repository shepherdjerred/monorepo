import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const web = "http://127.0.0.1:8080";
const internal = "http://127.0.0.1:8083";
const token = Bun.env["STORM_FORUM_MINECRAFT_LINK_TOKEN"];
if (token === undefined || token.length === 0) {
  throw new Error("The disposable forum needs its fixture link credential");
}

const timeout = Date.now() + 15_000;
let ready = false;
while (!ready && Date.now() < timeout) {
  ready = await fetch(web + "/livez")
    .then((response) => response.ok)
    .catch(() => false);
  if (!ready) await Bun.sleep(250);
}
assert.ok(ready, "The disposable forum web listener did not start");

const source = String.raw`
require '/app/forum/src/XF.php';
XF::start('/app/forum');
$app = XF::setupApp('XF\Cli\App');
$app->start();
$user = $app->db()->fetchOne(
    'SELECT user_id FROM xf_user
     WHERE user_state = ? AND user_id NOT IN (SELECT user_id FROM xf_storm_minecraft_link)
     ORDER BY user_id LIMIT 1',
    'valid'
);
echo $app->service('Storm\Forum:MinecraftLinks')->issue((int)$user);
`;
const issue = Bun.spawn(["php", "-r", source], {
  stdout: "pipe",
  stderr: "inherit",
  windowsHide: true,
});
const output = await new Response(issue.stdout).text();
const code = output.trim();
assert.equal(await issue.exited, 0);
if (!/^[a-f0-9]{32}$/u.test(code)) {
  throw new Error("The disposable forum did not issue a link code");
}
const body = JSON.stringify({
  code,
  uuid: randomUUID(),
  name: "LinkedWebFixture",
});

async function requestLinkStatus(origin: string, authorization?: string) {
  const response = await fetch(origin + "/internal/v1/minecraft/link", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization === undefined ? {} : { authorization }),
    },
    body,
    redirect: "manual",
  });
  return response.status;
}

const authorization = `Bearer ${token}`;
assert.equal(await requestLinkStatus(internal), 401);
assert.equal(await requestLinkStatus(web, authorization), 404);
assert.equal(await requestLinkStatus(internal, authorization), 200);
assert.equal(await requestLinkStatus(internal, authorization), 409);
process.stdout.write(
  "The private Minecraft link returned 401, 200 and 409 as expected. The public listener returned 404.\n",
);
