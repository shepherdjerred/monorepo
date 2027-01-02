import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  PlayerAvatar,
  skinHeadUrl,
} from "@shepherdjerred/storm-stats/web/player-head.tsx";
import { PlayerIdentityLink, PlayerRowHeader } from "./brand.tsx";

const HASH = "3f9a1c52e7b84d06a1f0c9d8e7b6a5f4";
const UUID = "069a79f4-44e9-4726-a5be-fca90e38aaf5";

describe("PlayerAvatar", () => {
  test("draws the generated SVG avatar without a skin hash", () => {
    for (const html of [
      renderToStaticMarkup(<PlayerAvatar seed={UUID} />),
      renderToStaticMarkup(<PlayerAvatar seed={UUID} skinHash={null} />),
      renderToStaticMarkup(<PlayerAvatar seed={UUID} skinHash={undefined} />),
    ]) {
      expect(html).toContain("<svg");
      expect(html).toContain('class="mc-avatar"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).not.toContain("mc-head");
      expect(html).not.toContain("/api/v1/heads/");
    }
  });

  test("draws the real head from the same-origin skin URL with a hash", () => {
    const html = renderToStaticMarkup(
      <PlayerAvatar seed={UUID} skinHash={HASH} />,
    );
    expect(html).not.toContain("<svg");
    expect(html).toContain('class="mc-head"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(
      `--skin:url(&quot;/api/v1/heads/${HASH}.png?v=2&quot;)`,
    );
    expect(skinHeadUrl(HASH)).toBe(`/api/v1/heads/${HASH}.png?v=2`);
    // Same origin only: the CSP allows `img-src 'self' data:`.
    expect(html).not.toContain("textures.minecraft.net");
    expect(html).not.toContain("http");
  });

  test("the large variant adds the large class in both modes", () => {
    expect(renderToStaticMarkup(<PlayerAvatar seed={UUID} large />)).toContain(
      'class="mc-avatar mc-avatar-lg"',
    );
    expect(
      renderToStaticMarkup(<PlayerAvatar seed={UUID} skinHash={HASH} large />),
    ).toContain('class="mc-head mc-head-lg"');
  });
});

describe("player identity components thread skinHash", () => {
  test("PlayerIdentityLink shows the head when it has a hash and the SVG when not", () => {
    const withSkin = renderToStaticMarkup(
      <PlayerIdentityLink uuid={UUID} name="Notch" skinHash={HASH} />,
    );
    expect(withSkin).toContain("mc-head");
    expect(withSkin).toContain("Notch");
    const without = renderToStaticMarkup(
      <PlayerIdentityLink uuid={UUID} name="Notch" skinHash={null} />,
    );
    expect(without).toContain("<svg");
    expect(without).not.toContain("mc-head");
    // A name-only link (no uuid, no hash) keeps the generated avatar.
    expect(renderToStaticMarkup(<PlayerIdentityLink name="Notch" />)).toContain(
      "<svg",
    );
  });

  test("PlayerRowHeader passes the hash through to its chip", () => {
    const html = renderToStaticMarkup(
      <table>
        <tbody>
          <tr>
            <PlayerRowHeader uuid={UUID} name="Notch" skinHash={HASH} />
          </tr>
        </tbody>
      </table>,
    );
    expect(html).toContain(`/api/v1/heads/${HASH}.png?v=2`);
    expect(html).toContain('<th scope="row">');
  });
});
