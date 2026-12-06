import {
  createContext,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react";
import { Loaded } from "#client/app/loaded.tsx";
import {
  IS_STANDALONE,
  fetchStandaloneAssetManifest,
} from "#client/app/standalone-backend.ts";
import { useQuery } from "@tanstack/react-query";
import {
  type AssetManifest,
  AssetManifestSchema,
  type BoardMeta,
} from "#shared/contract.ts";

export type AssetMode = AssetManifest["mode"];

export type AssetContextValue = {
  readonly mode: AssetMode;
  readonly manifest: AssetManifest;
  readonly boardMeta: BoardMeta | null;
  readonly getAssetUrl: (
    key: string,
    quality?: "standard" | "high",
  ) => string | null;
  readonly getAudioUrl: (key: string) => string | null;
};

const FALLBACK_MANIFEST: AssetManifest = {
  mode: "procedural",
  assets: {},
};

const AssetContext = createContext<AssetContextValue | null>(null);

async function fetchAssetManifest(): Promise<AssetManifest> {
  if (IS_STANDALONE) {
    return fetchStandaloneAssetManifest();
  }
  const response = await fetch("/api/assets/manifest");
  if (!response.ok) {
    throw new Error(
      `Failed to load asset manifest (${String(response.status)})`,
    );
  }
  const payload: unknown = await response.json();
  return AssetManifestSchema.parse(payload);
}

export function AssetProvider({
  children,
}: {
  readonly children: ReactNode;
}): ReactElement {
  const query = useQuery({
    queryKey: ["assets", "manifest"],
    queryFn: fetchAssetManifest,
    staleTime: Infinity,
    retry: 1,
  });

  const loadedManifest = Loaded.fromQuery(query);
  const manifest = Loaded.getOrElse(loadedManifest, FALLBACK_MANIFEST);

  const value = useMemo<AssetContextValue>(() => {
    return {
      mode: manifest.mode,
      manifest,
      boardMeta: manifest.boardMeta ?? null,
      getAssetUrl: (key: string, quality = "high") => {
        const entry = manifest.assets[key];
        if (!entry) return null;
        return quality === "standard" && entry.standard
          ? entry.standard.url
          : entry.url;
      },
      getAudioUrl: (key: string) => {
        const entry = manifest.audio?.[key];
        return entry === undefined ? null : entry.url;
      },
    };
  }, [manifest]);

  return (
    <AssetContext.Provider value={value}>{children}</AssetContext.Provider>
  );
}

export function useAssets(): AssetContextValue {
  const value = useContext(AssetContext);
  if (value === null) {
    throw new Error("useAssets must be used inside AssetProvider");
  }
  return value;
}
