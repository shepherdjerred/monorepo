export function WebGlFallback(): React.JSX.Element {
  return (
    <main className="lm-webgl-fallback">
      <div className="lm-webgl-card hud-glass">
        <img
          className="lm-webgl-mark"
          src="storm/brand/mark.svg"
          alt="The Storm"
          width={44}
          height={44}
        />
        <h1>WebGL2 is required for LiveMap</h1>
        <p>
          The Storm&apos;s interactive 3D world map uses WebGL2 hardware
          rendering, which is unavailable or disabled in this browser session.
        </p>
        <div className="lm-webgl-links">
          <a
            className="lm-mini-btn is-active"
            href="https://docs.ts-mc.net/survival/livemap/"
            rel="noopener noreferrer"
          >
            LiveMap Guide
          </a>
          <a
            className="lm-mini-btn"
            href="https://stats.ts-mc.net/"
            rel="noopener noreferrer"
          >
            Storm Stats
          </a>
          <a
            className="lm-mini-btn"
            href="https://ts-mc.net/"
            rel="noopener noreferrer"
          >
            The Storm Forums
          </a>
        </div>
      </div>
    </main>
  );
}
