export type EspMatch = {
  readonly name: string;
  readonly abuseEmail: string;
  readonly matchedBy: string;
};

export type HeaderForensics = {
  readonly originatingIp: string | null;
  readonly esp: EspMatch | null;
  readonly receivedHopCount: number;
};

type EspTuple = readonly [
  name: string,
  abuseEmail: string,
  headerNames: readonly string[],
  domainSuffixes: readonly string[],
];

const ESP_SIGNATURES: readonly EspTuple[] = [
  ["Amazon SES", "abuse@amazonaws.com", ["x-ses-outgoing"], [".amazonses.com"]],
  [
    "SendGrid",
    "abuse@sendgrid.com",
    ["x-sg-eid", "x-sg-id"],
    [".sendgrid.net", ".sendgrid.info"],
  ],
  [
    "Mailgun",
    "abuse@mailgun.com",
    ["x-mailgun-sending-ip", "x-mailgun-sid"],
    [".mailgun.org", ".mailgun.net"],
  ],
  [
    "Postmark",
    "abuse@postmarkapp.com",
    ["x-pm-message-id"],
    [".mtasv.net", ".postmarkapp.com"],
  ],
  [
    "Mailchimp / Mandrill",
    "abuse@mailchimp.com",
    ["x-mc-user", "x-mandrill-user"],
    [".mcsv.net", ".mandrillapp.com", ".rsgsv.net"],
  ],
  [
    "Brevo (Sendinblue)",
    "abuse@brevo.com",
    ["x-mailin-eids", "x-sib-id"],
    [".sendinblue.com", ".brevo.com", ".d.sender-sib.com"],
  ],
  [
    "HubSpot",
    "abuse@hubspot.com",
    ["x-hs-cid"],
    [".hubspotemail.net", ".hubspot.com"],
  ],
  ["SparkPost", "abuse@sparkpost.com", ["x-msys-api"], [".sparkpostmail.com"]],
];

const RESERVED_FIRST_OCTETS = new Set([0, 10, 127]);
const PRIVATE_B_RANGES: readonly (readonly [number, number, number])[] = [
  [172, 16, 31],
  [192, 168, 168],
  [169, 254, 254],
  [100, 64, 127],
];

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number.parseInt(segment, 10));
  if (parts.length !== 4) return true;
  if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a = 0, b = 0] = parts;
  if (RESERVED_FIRST_OCTETS.has(a) || a >= 224) return true;
  return PRIVATE_B_RANGES.some(
    ([oa, minB, maxB]) => a === oa && b >= minB && b <= maxB,
  );
}

function unfoldHeaderBlock(
  rawEml: string,
): readonly { name: string; value: string }[] {
  const splitIdx = rawEml.search(/\r?\n\r?\n/u);
  const headerSection = splitIdx === -1 ? rawEml : rawEml.slice(0, splitIdx);
  const lines = headerSection.split(/\r?\n/u);
  const headers: { name: string; value: string }[] = [];

  for (const line of lines) {
    if (/^[ \t]/u.test(line)) {
      const last = headers.at(-1);
      if (last !== undefined) {
        last.value = `${last.value} ${line.trim()}`;
      }
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.push({
      name: line.slice(0, colon).trim().toLowerCase(),
      value: line.slice(colon + 1).trim(),
    });
  }
  return headers;
}

function extractPublicIpFromReceived(value: string): string | null {
  const ipv4Regex = /\b((?:\d{1,3}\.){3}\d{1,3})\b/gu;
  for (const match of value.matchAll(ipv4Regex)) {
    const candidate = match[1];
    if (candidate !== undefined && !isPrivateOrReservedIpv4(candidate)) {
      return candidate;
    }
  }
  return null;
}

function detectEsp(
  headers: readonly { name: string; value: string }[],
): EspMatch | null {
  const headerNamesPresent = new Set(headers.map((h) => h.name));
  const combinedRoutingValues = headers
    .filter(
      (h) =>
        h.name === "received" ||
        h.name === "return-path" ||
        h.name === "dkim-signature" ||
        h.name === "authentication-results",
    )
    .map((h) => h.value)
    .join(" ");

  const tokens = (
    combinedRoutingValues.match(/[a-z0-9.-]+\.[a-z]{2,}/giu) ?? []
  ).map((t) => t.toLowerCase());
  for (const [
    name,
    abuseEmail,
    headerNames,
    domainSuffixes,
  ] of ESP_SIGNATURES) {
    const matchedHeader = headerNames.find((h) => headerNamesPresent.has(h));
    if (matchedHeader !== undefined) {
      return { name, abuseEmail, matchedBy: `header:${matchedHeader}` };
    }
    const matchedDomain = tokens.find((token) =>
      domainSuffixes.some((suffix) => token.endsWith(suffix)),
    );
    if (matchedDomain !== undefined) {
      return { name, abuseEmail, matchedBy: `domain:${matchedDomain}` };
    }
  }
  return null;
}

/**
 * Extracts the earliest public originating IP and ESP abuse desk from raw RFC 5322 headers.
 */
export function extractHeaderForensics(rawEml: string): HeaderForensics {
  const headers = unfoldHeaderBlock(rawEml);
  const receivedHeaders = headers.filter((h) => h.name === "received");

  // Received headers are prepended top-down; walk bottom-up to find the earliest external sender IP.
  let originatingIp: string | null = null;
  for (let i = receivedHeaders.length - 1; i >= 0; i -= 1) {
    const hop = receivedHeaders[i];
    if (hop === undefined) continue;
    const ip = extractPublicIpFromReceived(hop.value);
    if (ip !== null) {
      originatingIp = ip;
      break;
    }
  }

  return {
    originatingIp,
    esp: detectEsp(headers),
    receivedHopCount: receivedHeaders.length,
  };
}
