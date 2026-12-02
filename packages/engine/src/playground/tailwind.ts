import { compile } from 'tailwindcss';
// Tailwind's own stylesheet as text (esbuild's text loader); it imports nothing
import TAILWIND from 'tailwindcss/index.css';

/**
 * Tailwind in the playground's frame (plan 38), as the render-worker compiles it (`render/tailwind.ts`):
 * the candidates are the values of the rendered markup's `class` attributes, never its text, and the
 * assembling places the stylesheet where it does for the PDF. The worker minifies with Lightning CSS,
 * which a browser does not need.
 */
const CLASS = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

let compiler: ReturnType<typeof compile> | undefined;

export async function compileTailwind(sources: string[]): Promise<string> {
  const candidates = new Set<string>();
  for (const html of sources)
    for (const match of html.matchAll(CLASS))
      for (const name of (match[1] ?? match[2] ?? '').split(/\s+/))
        if (name) candidates.add(name);
  compiler ??= compile(TAILWIND);
  return (await compiler).build([...candidates].sort());
}
