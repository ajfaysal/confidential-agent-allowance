// Browser stub for node:url (only reached in Node CJS paths of the FHE SDK).
export function pathToFileURL(p) { return new URL(`file://${p}`); }
export default { pathToFileURL };
