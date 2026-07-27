/**
 * ESM resolve hook: rewrite relative './foo.js' specifiers to './foo.ts' when
 * a sibling .ts file exists.
 *
 * Why this exists: src/sim/*.ts follows the standard TS-ESM convention of
 * importing its own siblings with a '.js' extension (so the emitted JS is
 * valid ESM) even though only the .ts source exists on disk. Node's native
 * type-stripping (stable as of this Node version, no --experimental-strip-types
 * flag needed — see tests/support/register.mjs) strips TS syntax per-file but
 * does NOT do this .js->.ts resolution rewrite; that's ts-node/tsx territory,
 * and we were told to avoid a build step. This ~10 line hook is the "tiny"
 * alternative: it lets node --test import src/sim/world.ts directly, which
 * then imports './collision.js' etc., and this hook redirects those to the
 * real .ts files. src/ itself is never touched.
 */
export async function resolve(specifier, context, nextResolve) {
  const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
  if (isRelative && specifier.endsWith('.js')) {
    try {
      return await nextResolve(specifier.slice(0, -3) + '.ts', context);
    } catch {
      // No .ts sibling (e.g. a real .js file such as a test fixture) — fall
      // through to normal resolution below.
    }
  }
  return nextResolve(specifier, context);
}
