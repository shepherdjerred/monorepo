import {
  createContext,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react";
import { Loaded } from "#client/app/loaded.tsx";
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
  readonly has3dModels: boolean;
  readonly boardMeta: BoardMeta | null;
  readonly getAssetUrl: (key: string) => string | null;
  readonly getModelUrl: (key: string) => string | null;
  readonly getAudioUrl: (key: string) => string | null;
};

const FALLBACK_MANIFEST: AssetManifest = {
  mode: "procedural",
  assets: {},
};

const AssetContext = createContext<AssetContextValue | null>(null);

async function fetchAssetManifest(): Promise<AssetManifest> {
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
    const has3dModels =
      manifest.mode === "steam" &&
      manifest.models !== undefined &&
      Object.keys(manifest.models).length > 0;

    return {
      mode: manifest.mode,
      manifest,
      has3dModels,
      boardMeta: manifest.boardMeta ?? null,
      getAssetUrl: (key: string) => {
        const entry = manifest.assets[key];
        return entry === undefined ? null : entry.url;
      },
      getModelUrl: (key: string) => {
        const entry = manifest.models?.[key];
        return entry === undefined ? null : entry.url;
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
