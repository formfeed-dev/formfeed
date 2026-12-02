/**
 * What a frame of the playground adds to the engine (plan 38), beyond the template's own markup: Tailwind's
 * stylesheet and charts drawn as pictures. The frames that need neither hold this empty module;
 * `build-playground.mjs` puts `tailwind.ts` and `charts.ts` in the others in its place.
 */
export interface PlaygroundFeatures {
  /** Tailwind's stylesheet for the classes of the rendered markup. */
  tailwind?(sources: string[]): Promise<string>;
  /** The document with every `chart` helper's canvas drawn as a picture. */
  charts?(document: string): Promise<string>;
}

export const features: PlaygroundFeatures = {};
