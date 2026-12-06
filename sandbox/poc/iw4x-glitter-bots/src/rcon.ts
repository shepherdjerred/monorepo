const RCON_HEADER = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
const DEFAULT_RCON_TIMEOUT_MS = 2000;
const RESPONSE_SETTLE_MS = 120;

export type RconCommandOptions = {
  host: string;
  port: number;
  password: string;
  command: string;
  timeoutMs?: number;
};

/**
 * Builds a Quake 3 / IW4x connectionless UDP RCon packet:
 * 0xFF 0xFF 0xFF 0xFF + "rcon <password> <command>\n"
 */
export function buildRconPacket(password: string, command: string): Uint8Array {
  const encoder = new TextEncoder();
  const payload = encoder.encode(`rcon ${password} ${command}\n`);
  const packet = new Uint8Array(RCON_HEADER.length + payload.length);
  packet.set(RCON_HEADER, 0);
  packet.set(payload, RCON_HEADER.length);
  return packet;
}

function decodeRconChunk(data: Uint8Array): string {
  let offset = 0;
  if (
    data.length >= 4 &&
    data[0] === 0xff &&
    data[1] === 0xff &&
    data[2] === 0xff &&
    data[3] === 0xff
  ) {
    offset = 4;
  }
  const decoded = new TextDecoder().decode(data.subarray(offset));
  return decoded.startsWith("print\n")
    ? decoded.slice("print\n".length)
    : decoded;
}

/**
 * Sends a single UDP RCon command to an IW4x server and collects response packets.
 */
export async function sendRconCommand(
  options: RconCommandOptions,
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_RCON_TIMEOUT_MS;
  const packet = buildRconPacket(options.password, options.command);

  const chunks: string[] = [];
  let settled = false;
  let overallTimer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let resolvePromise: ((value: string) => void) | undefined;
  let rejectPromise: ((reason: Error) => void) | undefined;

  const responsePromise = new Promise<string>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const finish = (err?: Error): void => {
    if (settled) {
      return;
    }
    settled = true;
    if (overallTimer !== undefined) {
      clearTimeout(overallTimer);
    }
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
    }
    if (err === undefined) {
      resolvePromise?.(chunks.join(""));
    } else {
      rejectPromise?.(err);
    }
  };

  const socket = await Bun.udpSocket({
    binaryType: "uint8array",
    connect: {
      hostname: options.host,
      port: options.port,
    },
    socket: {
      data(_sock, data) {
        chunks.push(decodeRconChunk(data));
        if (settleTimer !== undefined) {
          clearTimeout(settleTimer);
        }
        settleTimer = setTimeout(() => {
          finish();
        }, RESPONSE_SETTLE_MS);
      },
      error(_sock, err) {
        finish(err);
      },
    },
  });

  try {
    overallTimer = setTimeout(() => {
      finish();
    }, timeoutMs);

    const sent = socket.send(packet);
    if (!sent) {
      throw new Error(
        `Failed to send UDP RCon packet to ${options.host}:${String(options.port)}`,
      );
    }

    return await responsePromise;
  } finally {
    if (overallTimer !== undefined) {
      clearTimeout(overallTimer);
    }
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer);
    }
    socket.close();
  }
}
