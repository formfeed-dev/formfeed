import type { VersionSource } from '../lib/assemble';

/**
 * What an example page of formfeed.dev and its engine frame say to each other (plan 38). The frame has
 * an opaque origin and a policy of its own, because two of the engines compile a template into a
 * function; the page talks to it over one `MessagePort`. Everything is data, and the page reads an
 * answer as data from a stranger, because a template that escaped its engine could have written it.
 *
 * This module holds no code, so the site can take its types without taking an engine along.
 */

/** The protocol's revision, which the frame names when it is ready; the page refuses another. */
export const PLAYGROUND_PROTOCOL = 1;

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
  | { id: number; ok: true; document: string; ms: number }
  | { id: number; ok: false; error: PlaygroundError; ms: number };
