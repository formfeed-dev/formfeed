// Builds the playground's engine frame (plan 38) from `src/playground/entry.ts`: one HTML document with
// the runtime inline, which the site serves under a policy of its own. It is built where it is used
// (`landing:playground`, which the site's build and dev server depend on) and never committed.
//
//   node packages/engine/scripts/build-playground.mjs [<output folder>]
//
// Without an argument it writes `dist/packages/engine/playground/engine-jinja2.html`.
//
// One engine and no barcodes: of the three engines' 1.5 MB, bwip-js is 59 % and the invoice examples
// need neither it nor Liquid nor Handlebars. A barcode in the template says so instead of drawing.
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = join(root, '..', '..');
export const defaultFolder = join(workspace, 'dist/packages/engine/playground');

/** What a barcode's render says here; the helper puts its own name before it. */
export const NO_BARCODES =
  'barcodes are not part of this playground; the editor and the API draw them';

/** The engines left out, as the modules that register them name their exports. */
const leftOut = {
  './liquid': `export const liquidEngine = undefined;
export const analyzeLiquid = undefined;
export const liquidBuiltinFilters = new Set();`,
  './handlebars': `export const handlebarsEngine = undefined;
export const analyzeHandlebars = undefined;`,
};

const leaveOut = {
  name: 'leave-out',
  setup(b) {
    b.onResolve({ filter: /^\.\/(liquid|handlebars)$/ }, (args) =>
      /[\\/]engines[\\/]index\.ts$/.test(args.importer)
        ? { path: args.path, namespace: 'left-out' }
        : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'left-out' }, (args) => ({
      contents: leftOut[args.path],
      loader: 'js',
    }));
    b.onResolve({ filter: /^bwip-js$/ }, (args) => ({
      path: args.path,
      namespace: 'no-barcodes',
    }));
    b.onLoad({ filter: /.*/, namespace: 'no-barcodes' }, () => ({
      contents: `export function toSVG() { throw new Error(${JSON.stringify(NO_BARCODES)}); }`,
      loader: 'js',
    }));
  },
};

/** The same rule as the template sandbox's: the engine stays free of Node's own modules. */
const noNodeBuiltins = {
  name: 'no-node-builtins',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => ({
      errors: [
        {
          text: `${args.path} is a Node built-in, which a browser does not have (imported by ${args.importer})`,
        },
      ],
    }));
  },
};

export async function buildPlaygroundRuntime({ minify = true } = {}) {
  const result = await build({
    entryPoints: [join(root, 'src/playground/entry.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify,
    legalComments: 'none',
    logLevel: 'silent',
    tsconfig: join(root, 'tsconfig.lib.json'),
    plugins: [leaveOut, noNodeBuiltins],
  });
  return result.outputFiles[0].text;
}

/**
 * The frame's document. The runtime stands inline, so the frame's policy names no host at all
 * (`script-src 'unsafe-inline' 'unsafe-eval'`, `apps/landing/public/_headers`).
 *
 * Two sequences would end or swallow an inline script whatever JavaScript makes of them: `</script`,
 * and `<!--`, after which the parser no longer takes a `</script>` for the end where a `<script` came
 * between (markdown-it reads comments, and the engine writes script tags). Both occur in strings and
 * regular expressions only, where the escapes mean the same characters.
 */
export function playgroundDocument(runtime) {
  const script = runtime
    .replace(/<\/script/gi, '<\\/script')
    .replaceAll('<!--', '\\x3c!--');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<title>Formfeed's template engine</title>
</head>
<body>
<script>${script}</script>
</body>
</html>
`;
}

// run directly (drive letters may differ in case on Windows), not imported by a spec
if (
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() ===
    fileURLToPath(import.meta.url).toLowerCase()
) {
  const folder = resolve(process.argv[2] ?? defaultFolder);
  const file = join(folder, 'engine-jinja2.html');
  const text = playgroundDocument(await buildPlaygroundRuntime());
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, text);
  console.log(
    `wrote ${file} (${Math.round(Buffer.byteLength(text) / 1024)} kB)`,
  );
}
