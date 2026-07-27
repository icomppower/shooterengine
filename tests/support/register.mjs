/**
 * Registers the .js->.ts resolution hook before any test file loads.
 * Loaded via `node --import ./tests/support/register.mjs --test tests/*.test.mjs`
 * (see package.json's "test" script).
 */
import { register } from 'node:module';

register('./ts-loader.mjs', import.meta.url);
