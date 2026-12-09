import grok from './grok.js';
import claude from './claude.js';
import agy from './agy.js';

export const ADAPTERS = { grok, claude, agy };

export function getAdapter(name) {
  return Object.hasOwn(ADAPTERS, name) ? ADAPTERS[name] : null;
}
