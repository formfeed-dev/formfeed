// Tailwind's stylesheet, which `build-playground.mjs` loads as text for the playground's frame that compiles
// Tailwind (`tailwind.ts`). Kept here, not in `src/types/modules.d.ts`, which the published package's entry
// references: Tailwind is no dependency of the published package.
declare module 'tailwindcss/index.css' {
  const text: string;
  export default text;
}

// Paged.js's polyfill as text, which `build-playground.mjs` puts into the pages frame (`pages.ts`). The import
// names the package, so that the public repository's export finds it and installs it for that build.
declare module 'pagedjs/dist/paged.polyfill.min.js' {
  const text: string;
  export default text;
}
