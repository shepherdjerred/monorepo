import type { BaseIntegrationHooks } from "astro";
import type { ReactNode } from "react";

export type PageRenderer =
  | {
      render: RenderFunction;
      filter?: FilterFunction | undefined;
      renderMetadata?: never;
      renderPng?: never;
    }
  | {
      /** Read only the Open Graph fields without creating a browser window. */
      renderMetadata: (details: PageDetails) => ReactNode | Promise<ReactNode>;
      /** May reuse the PNG when all inputs to the metadata template match.
       * Each destination page still goes through metadata and URL validation. */
      renderPng?: (
        details: PageDetails,
        draw: () => Promise<Uint8Array>,
        options: IntegrationOptions,
      ) => Promise<Uint8Array>;
      filter?: never;
      render?: never;
    };

export type IntegrationInput = PageRenderer & {
  options: PartialIntegrationOptions;
  pathFilter?: PathFilterFunction;
};

/** When applied to PartialIntegrationOptions this type equals IntegrationOptions */
export type IntegrationDefaults = {
  width: number;
  height: number;
  verbose: boolean;
};

/**
 * IntegrationOptions with some optional properties. This is what we expose to the user. It allows us to
 * merge the defaults with the user's options and ensure that all required properties are present.
 */
export type PartialIntegrationOptions = Omit<
  Omit<SatoriOptions, "width">,
  "height"
> &
  Partial<IntegrationDefaults>;

/**
 * The options that we use internally. This ensures that all options are configured, either with something
 * the user provided or with a default value.
 */
export type IntegrationOptions = PartialIntegrationOptions &
  IntegrationDefaults;

/** This is the page data passed in by Astro */
export type Page = {
  pathname: string;
};

/** A function that filters pages before their output files are read */
export type PathFilterFunction = (input: Page) => Promise<boolean> | boolean;

/** The input Astro passes to the build done hook */
export type AstroBuildDoneHookInput = Parameters<
  BaseIntegrationHooks["astro:build:done"]
>[0];

/** The input arguments to a `RenderFunction` */
export type RenderFunctionInput = {
  pathname: string;
  dir: URL;
  document: Document;
} & PageDetails;

/** A function that filters which pages should have Open Graph images generated for them **/
export type FilterFunction = (
  input: RenderFunctionInput,
) => Promise<boolean> | boolean;

/** A function that renders some page input to React */
export type RenderFunction = (
  input: RenderFunctionInput,
) => ReactNode | Promise<ReactNode>;

/** Basic information about a page */
export type PageDetails = {
  title: string;
  description?: string;
  url: string;
  type: string;
  image: string;
};

type NonEmptyArray<T> = [T, ...T[]];

/** Types copied from Satori */
export type SatoriWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
export type SatoriFontStyle = "normal" | "italic";
export type SatoriFontOptions = {
  data: Buffer | ArrayBuffer;
  name: string;
  weight?: SatoriWeight;
  style?: SatoriFontStyle;
  lang?: string;
};
export type SatoriOptions = {
  width: number;
  height: number;
  fonts: NonEmptyArray<SatoriFontOptions>;
  /** Callback to load additional assets like emoji images or fallback fonts */
  loadAdditionalAsset?: (
    languageCode: string,
    segment: string,
  ) => Promise<string | SatoriFontOptions[]>;
};
