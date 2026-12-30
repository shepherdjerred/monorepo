import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";

export type MacOsPromptKind =
  | "permission"
  | "auth"
  | "system_ui"
  | "accessibility";

export type RawMacOsWindow = {
  readonly id: number;
  readonly pid: number;
  readonly owner: string;
  readonly title: string;
  readonly layer: number;
  readonly alpha: number;
  readonly width: number;
  readonly height: number;
};

export type DetectedMacOsPrompt = {
  readonly id: number;
  readonly owner: string;
  readonly title: string;
  readonly kind: MacOsPromptKind;
  readonly label: string;
  readonly width: number;
  readonly height: number;
};

const PROMPT_OWNERS: Readonly<
  Record<string, { readonly kind: MacOsPromptKind; readonly label: string }>
> = {
  UserNotificationCenter: {
    kind: "permission",
    label: "macOS permission prompt",
  },
  CoreServicesUIAgent: {
    kind: "system_ui",
    label: "macOS security prompt",
  },
  SecurityAgent: {
    kind: "auth",
    label: "macOS authentication prompt",
  },
  coreautha: {
    kind: "auth",
    label: "macOS authentication prompt",
  },
  LocalAuthenticationUIAgent: {
    kind: "auth",
    label: "macOS authentication prompt",
  },
  universalAccessAuthWarn: {
    kind: "accessibility",
    label: "macOS Accessibility permission prompt",
  },
};

const MIN_DIALOG_WIDTH = 140;
const MIN_DIALOG_HEIGHT = 80;
const MIN_DIALOG_ALPHA = 0.05;

export function classifyMacOsPromptWindows(
  windows: readonly RawMacOsWindow[],
): readonly DetectedMacOsPrompt[] {
  const bestByOwner = new Map<string, DetectedMacOsPrompt>();
  for (const win of windows) {
    const spec = PROMPT_OWNERS[win.owner];
    if (spec === undefined) continue;
    if (
      win.width < MIN_DIALOG_WIDTH ||
      win.height < MIN_DIALOG_HEIGHT ||
      win.alpha <= MIN_DIALOG_ALPHA
    ) {
      continue;
    }
    const existing = bestByOwner.get(win.owner);
    const area = win.width * win.height;
    const prevArea =
      existing === undefined ? -1 : existing.width * existing.height;
    if (area > prevArea) {
      bestByOwner.set(win.owner, {
        id: win.id,
        owner: win.owner,
        title: win.title,
        kind: spec.kind,
        label: spec.label,
        width: win.width,
        height: win.height,
      });
    }
  }
  return [...bestByOwner.values()];
}

const CF_STRING_ENCODING_UTF8 = 0x08_00_01_00;
const CF_NUMBER_SINT64 = 4;
const CF_NUMBER_DOUBLE = 13;
const CG_WINDOW_ON_SCREEN_NO_DESKTOP = 1 | 16;

type DarwinFfiHandle = {
  readonly listOnScreenWindows: () => readonly RawMacOsWindow[];
};

let ffiInitialized = false;
let cachedFfi: DarwinFfiHandle | null = null;

function loadDarwinWindowFfi(): DarwinFfiHandle | null {
  if (ffiInitialized) return cachedFfi;
  ffiInitialized = true;
  if (process.platform !== "darwin") {
    return null;
  }
  try {
    const cf = dlopen(
      "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
      {
        CFArrayGetCount: { args: [FFIType.ptr], returns: FFIType.i64 },
        CFArrayGetValueAtIndex: {
          args: [FFIType.ptr, FFIType.i64],
          returns: FFIType.ptr,
        },
        CFDictionaryGetValue: {
          args: [FFIType.ptr, FFIType.ptr],
          returns: FFIType.ptr,
        },
        CFStringCreateWithCString: {
          args: [FFIType.ptr, FFIType.cstring, FFIType.u32],
          returns: FFIType.ptr,
        },
        CFStringGetCString: {
          args: [FFIType.ptr, FFIType.ptr, FFIType.i64, FFIType.u32],
          returns: FFIType.bool,
        },
        CFNumberGetValue: {
          args: [FFIType.ptr, FFIType.i64, FFIType.ptr],
          returns: FFIType.bool,
        },
        CFRelease: { args: [FFIType.ptr], returns: FFIType.void },
      },
    );
    const cg = dlopen(
      "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
      {
        CGWindowListCopyWindowInfo: {
          args: [FFIType.u32, FFIType.u32],
          returns: FFIType.ptr,
        },
        CGRectMakeWithDictionaryRepresentation: {
          args: [FFIType.ptr, FFIType.ptr],
          returns: FFIType.bool,
        },
      },
    );

    type CfRef = Pointer | bigint | null;

    const toPointer = (ref: CfRef): Pointer | null =>
      ref === null || typeof ref === "bigint" ? null : ref;

    const makeKey = (name: string): Pointer | null =>
      toPointer(
        cf.symbols.CFStringCreateWithCString(
          null,
          Buffer.from(`${name}\0`),
          CF_STRING_ENCODING_UTF8,
        ),
      );

    const kOwner = makeKey("kCGWindowOwnerName");
    const kName = makeKey("kCGWindowName");
    const kLayer = makeKey("kCGWindowLayer");
    const kPid = makeKey("kCGWindowOwnerPID");
    const kNum = makeKey("kCGWindowNumber");
    const kAlpha = makeKey("kCGWindowAlpha");
    const kBounds = makeKey("kCGWindowBounds");

    const strBuf = new Uint8Array(512);
    const i64Buf = new BigInt64Array(1);
    const f64Buf = new Float64Array(1);
    const rectBuf = new Float64Array(4);
    const decoder = new TextDecoder();

    const readStr = (ref: CfRef): string => {
      const p = toPointer(ref);
      if (p === null) return "";
      const ok = cf.symbols.CFStringGetCString(
        p,
        ptr(strBuf),
        strBuf.length,
        CF_STRING_ENCODING_UTF8,
      );
      if (!ok) return "";
      const zeroIdx = strBuf.indexOf(0);
      return decoder.decode(
        zeroIdx === -1 ? strBuf : strBuf.subarray(0, zeroIdx),
      );
    };

    const readInt = (ref: CfRef): number => {
      const p = toPointer(ref);
      if (p === null) return 0;
      i64Buf[0] = 0n;
      cf.symbols.CFNumberGetValue(p, CF_NUMBER_SINT64, ptr(i64Buf));
      return Number(i64Buf[0]);
    };

    const readDouble = (ref: CfRef): number => {
      const p = toPointer(ref);
      if (p === null) return 1;
      f64Buf[0] = 1;
      cf.symbols.CFNumberGetValue(p, CF_NUMBER_DOUBLE, ptr(f64Buf));
      return f64Buf[0];
    };

    cachedFfi = {
      listOnScreenWindows: () => {
        const list = toPointer(
          cg.symbols.CGWindowListCopyWindowInfo(
            CG_WINDOW_ON_SCREEN_NO_DESKTOP,
            0,
          ),
        );
        if (list === null) return [];
        try {
          const count = Number(cf.symbols.CFArrayGetCount(list));
          const windows: RawMacOsWindow[] = [];
          for (let i = 0; i < count; i += 1) {
            const dict = toPointer(cf.symbols.CFArrayGetValueAtIndex(list, i));
            if (dict === null) continue;
            const boundsDict = toPointer(
              cf.symbols.CFDictionaryGetValue(dict, kBounds),
            );
            rectBuf.fill(0);
            const hasRect =
              boundsDict !== null &&
              cg.symbols.CGRectMakeWithDictionaryRepresentation(
                boundsDict,
                ptr(rectBuf),
              );
            windows.push({
              id: readInt(cf.symbols.CFDictionaryGetValue(dict, kNum)),
              pid: readInt(cf.symbols.CFDictionaryGetValue(dict, kPid)),
              layer: readInt(cf.symbols.CFDictionaryGetValue(dict, kLayer)),
              alpha: readDouble(cf.symbols.CFDictionaryGetValue(dict, kAlpha)),
              owner: readStr(cf.symbols.CFDictionaryGetValue(dict, kOwner)),
              title: readStr(cf.symbols.CFDictionaryGetValue(dict, kName)),
              width: hasRect ? Math.round(rectBuf[2] ?? 0) : 0,
              height: hasRect ? Math.round(rectBuf[3] ?? 0) : 0,
            });
          }
          return windows;
        } finally {
          cf.symbols.CFRelease(list);
        }
      },
    };
    return cachedFfi;
  } catch {
    cachedFfi = null;
    return null;
  }
}

let cachedResult: {
  readonly expiresAt: number;
  readonly prompts: readonly DetectedMacOsPrompt[];
} | null = null;

export function detectMacOsPrompts(options?: {
  readonly fixtureMode?: boolean;
}): readonly DetectedMacOsPrompt[] {
  if (options?.fixtureMode === true || process.platform !== "darwin") {
    return [];
  }
  const now = Date.now();
  if (cachedResult !== null && now < cachedResult.expiresAt) {
    return cachedResult.prompts;
  }
  const ffi = loadDarwinWindowFfi();
  if (ffi === null) return [];
  const prompts = classifyMacOsPromptWindows(ffi.listOnScreenWindows());
  cachedResult = { expiresAt: now + 1500, prompts };
  return prompts;
}
