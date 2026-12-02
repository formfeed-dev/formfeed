// Tailwind's stylesheet, which `build-playground.mjs` loads as text for the playground's frame that compiles
// Tailwind (`tailwind.ts`). Kept here, not in `src/types/modules.d.ts`, which the published package's entry
// references: Tailwind is no dependency of the published package.
declare module 'tailwindcss/index.css' {
  const text: string;
  export default text;
}
