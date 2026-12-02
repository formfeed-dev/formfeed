import type { VersionSource } from '../lib/assemble';

/**
 * What an example page of formfeed.dev and its engine frame say to each other (plan 38). The frame has
 * an opaque origin and a policy of its own, because two of the engines compile a template into a
 * function; the page talks to it over one `MessagePort`. Everything is data, and the page reads an
 * answer as data from a stranger, because a template that escaped its engine could have written it.
 *
 * This module holds no engine, so the site can take its types and the list of frames without taking an
 * engine along.
 */

/** The protocol's revision, which the frame names when it is ready; the page refuses another. */
export const PLAYGROUND_PROTOCOL = 2;

/**
 * Where a paged document names Paged.js: the pages frame (`engine-pages`) puts the script itself in
 * its place, because no frame of the playground loads anything.
 */
export const PAGED_SCRIPT = 'formfeed:pagedjs';

/** The frame's word that it is ready, sent to its parent. */
export interface PlaygroundReady {
  type: 'formfeed:playground-ready';
  protocol: number;
  /** Whether the frame's policy lets an engine compile a template. */
  compiles: boolean;
}

/** The page's answer to it, with the port as the message's only transferred object. */
export interface PlaygroundPort {
  type: 'formfeed:playground-port';
}

export interface PlaygroundRequest {
  id: number;
  version: VersionSource;
  data: unknown;
  context: {
    locale: string;
    timezone: string;
    currency: string;
    i18n?: Record<string, Record<string, string>>;
    /** Over the engine's own limits; a page wants a template that does not end stopped soon. */
    limits?: { ms?: number; outputBytes?: number };
  };
  /**
   * The document as the engine assembles it, with its parts, for the pages frame to lay out in pages
   * (`draft` of the answer), in place of the one sheet a page shows.
   */
  paged?: boolean;
}

/** What the pages frame lays out: the engine's assembled document and the parts around it. */
export interface PlaygroundDraft {
  document: string;
  headerHtml?: string;
  footerHtml?: string;
  /** The template's settings as the engine merged them. */
  settings: Record<string, unknown>;
}

/** A typeface the pages frame lays the document out in, as the page has it from the site. */
export interface PlaygroundFont {
  family: string;
  weight: string;
  range: string;
  /** The optical size the face is fixed at, where the PDF has it so; else every size takes its own. */
  opsz?: number;
  data: ArrayBuffer;
}

/** What the page asks the pages frame. */
export interface PagesRequest {
  id: number;
  draft: PlaygroundDraft;
  /** The head of the document the page shows, put in once the pages stand. */
  head: string;
  fonts: PlaygroundFont[];
  /** The paper in CSS pixels, which the pages are laid out in. */
  sheet: { width: number; height: number };
}

export interface PlaygroundError {
  kind: 'syntax' | 'runtime' | 'limit' | 'error';
  message: string;
  line?: number;
  column?: number;
  /** `template` is the source the visitor edits; anything else of the version is `other`. */
  part: 'template' | 'other';
}

export type PlaygroundAnswer =
  | {
      id: number;
      ok: true;
      document: string;
      ms: number;
      draft?: PlaygroundDraft;
    }
  | { id: number; ok: false; error: PlaygroundError; ms: number };

/** What a frame of the playground holds: one engine, and what its examples need beyond it. */
export interface PlaygroundFrame {
  engine: 'jinja2' | 'liquid' | 'handlebars';
  /** `bwip-js`, 59 % of a frame that has it: the `barcode` helper. QR codes and GiroCodes draw without it. */
  barcodes?: boolean;
  /** Chart.js, which draws a `chart` helper's canvas as a picture, since the page shows the document without a script. */
  charts?: boolean;
  /** Tailwind's compiler, for a template that says `settings.tailwind`, as the render-worker compiles it. */
  tailwind?: boolean;
}

/**
 * The frames `build-playground.mjs` writes, `/playground/engine-<name>` on the site. A frame carries only
 * what its examples need, so the invoice's click still loads one engine and no barcodes; an example whose
 * needs no frame meets fails the site's `playground.spec.ts` until one is added here.
 */
export const PLAYGROUND_FRAMES = {
  jinja2: { engine: 'jinja2' },
  'jinja2-barcodes': { engine: 'jinja2', barcodes: true },
  'jinja2-charts': { engine: 'jinja2', charts: true },
  liquid: { engine: 'liquid' },
  'liquid-barcodes': { engine: 'liquid', barcodes: true },
  'liquid-tailwind': { engine: 'liquid', tailwind: true },
  handlebars: { engine: 'handlebars' },
} as const satisfies Record<string, PlaygroundFrame>;

export type PlaygroundFrameName = keyof typeof PLAYGROUND_FRAMES;

/** The name of the frame that holds exactly these needs, or undefined where none is built. */
export function playgroundFrameFor(
  needs: PlaygroundFrame,
): PlaygroundFrameName | undefined {
  const name = [
    needs.engine,
    needs.barcodes && 'barcodes',
    needs.charts && 'charts',
    needs.tailwind && 'tailwind',
  ]
    .filter(Boolean)
    .join('-');
  return name in PLAYGROUND_FRAMES ? (name as PlaygroundFrameName) : undefined;
}
