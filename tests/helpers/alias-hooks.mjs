// Lets `node --test` load src/lib/*.ts directly (Node >= 22.18 strips TypeScript types): maps the Next.js
// "@/..." alias to src/ and adds the .ts extension that TypeScript imports leave out.
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) return next(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
  if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith(".ts"))
    return next(`${specifier}.ts`, context);
  return next(specifier, context);
}
