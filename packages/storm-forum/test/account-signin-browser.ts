import { createHmac } from "node:crypto";
import { z } from "zod";

export const forum = "http://127.0.0.1:18796";
export const account = "http://127.0.0.1:18797";
export const connect = `${forum}/register/connected-accounts/storm_account/`;

export const words = (html: string) =>
  html
    .replaceAll(/<(?<tag>script|style|head)[\s\S]*?<\/\k<tag>>/gu, " ")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ");
export const field = (html: string, name: string) => {
  const value = new RegExp(`name="${name}" value="(?<value>[^"]*)"`, "u").exec(
    html,
  )?.groups?.["value"];
  if (value === undefined) throw new Error(`The page has no ${name} field`);
  return value.replaceAll("&amp;", "&");
};

/** One browser: its cookies and where it ended up. */
export class Browser {
  url = "";
  readonly cookies = new Map<string, string>();
  /** A secure browser reaches the forum as if through its https proxy. */
  constructor(
    private readonly password: string,
    private readonly secure = false,
  ) {}

  async step(url: string, form?: Record<string, string>) {
    this.url = this.secure ? url.replace(/^https:/u, "http:") : url;
    const response = await fetch(this.url, {
      method: form === undefined ? "GET" : "POST",
      redirect: "manual",
      headers: {
        cookie: [...this.cookies].map((pair) => pair.join("=")).join("; "),
        "user-agent": "Mozilla/5.0 (fixture)",
        ...(this.secure ? { "x-forwarded-proto": "https" } : {}),
      },
      ...(form === undefined ? {} : { body: new URLSearchParams(form) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      const value = pair.slice(at + 1);
      if (value === "" || /max-age=0\b/iu.test(line))
        this.cookies.delete(pair.slice(0, at));
      else this.cookies.set(pair.slice(0, at), value);
    }
    return response;
  }

  /** The next address, if this answer redirects. */
  next(response: Response) {
    const location = response.headers.get("location");
    return location === null ? undefined : new URL(location, this.url).href;
  }

  async open(url: string, form?: Record<string, string>) {
    let response = await this.step(url, form);
    for (let hops = 0; hops < 10; hops++) {
      const next = this.next(response);
      if (next === undefined) return response.text();
      response = await this.step(next);
    }
    throw new Error(`Too many redirects, last at ${this.url}`);
  }

  /** Who the forum says is signed in. A banned member gets an error page instead. */
  async viewer() {
    const response = await this.step(`${forum}/storm-stats/viewer`);
    if (!response.ok) return `HTTP ${String(response.status)}`;
    return z
      .object({ viewer: z.object({ username: z.string() }).nullable() })
      .parse(await response.json()).viewer?.username;
  }

  async logIn(name: string, page = `${forum}/login/`) {
    const html = await this.open(page);
    return this.open(`${forum}/login/login`, {
      _xfToken: field(html, "_xfToken"),
      _xfRedirect: field(html, "_xfRedirect"),
      login: name,
      password: this.password,
      remember: "1",
    });
  }

  /** Presses the Storm account button and stops before the first redirect. */
  async press(subject: string) {
    this.cookies.set("fixture_account", subject);
    const html = await this.open(`${connect}?setup=1`);
    return this.step(`${connect}?setup=1`, {
      _xfToken: field(html, "_xfToken"),
      _xfRedirect: `${forum}/`,
    });
  }

  async follow(response: Response, hops = Number.POSITIVE_INFINITY) {
    let current = response;
    for (let hop = 0; hop < hops; hop++) {
      const next = this.next(current);
      if (next === undefined) break;
      current = await this.step(next);
    }
    return current;
  }

  /** The page the button leads to, whatever that turns out to be. */
  async arrive(subject: string) {
    const response = await this.follow(await this.press(subject));
    return response.text();
  }

  async signIn(subject: string) {
    return words(await this.arrive(subject));
  }
}

/** A base32 digit: A to Z, then 2 to 7. */
const digit = (letter: string) =>
  /[2-7]/u.test(letter)
    ? Number(letter) + 24
    : (letter.codePointAt(0) ?? 0) - 65;

/** The code for a TOTP secret, counted in 30-second steps from now. */
export function oneTimeCode(secret: string, steps = 0) {
  const bits = Array.from(secret, (letter) =>
    digit(letter).toString(2).padStart(5, "0"),
  ).join("");
  const key = Buffer.from(
    (bits.match(/.{8}/gu) ?? []).map((byte) => Number.parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + steps));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest.readUInt8(19) % 16;
  const code = (digest.readUInt32BE(offset) % 2 ** 31) % 1_000_000;
  return String(code).padStart(6, "0");
}
