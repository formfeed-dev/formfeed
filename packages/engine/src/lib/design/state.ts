import { designOutputHash } from './hash';
import { parseDesign } from './parse';
import type { DesignDocument } from './types';

/**
 * What a version's design is to its code (plan 16 §4.5), one rule for the editor, `formfeed
 * validate` and the API's validate:
 * - `none`: a code template.
 * - `attached`: the body and CSS hash to `design.output`, so the design owns them.
 * - `stale`: someone edited the code; the design no longer describes it.
 * - `invalid`: `settings.design` is not a design the editor can open; the template stays code.
 */
export type DesignState =
  | { kind: 'none' }
  | { kind: 'invalid'; problems: string[] }
  | { kind: 'attached' | 'stale'; design: DesignDocument };

export function designStateOf(
  raw: unknown,
  html: string,
  css: string,
): DesignState {
  if (raw === undefined || raw === null) return { kind: 'none' };
  const parsed = parseDesign(raw);
  if (!parsed.design) return { kind: 'invalid', problems: parsed.problems };
  return {
    kind:
      parsed.design.output === designOutputHash(html, css)
        ? 'attached'
        : 'stale',
    design: parsed.design,
  };
}
