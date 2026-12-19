// The contract every model reply must meet. Property order matters: models write
// fields in this order, so the name and description stream in before the code.
export const SPEC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'description', 'matches', 'css', 'js'],
  propertyOrdering: ['name', 'description', 'matches', 'css', 'js'],
  properties: {
    name: { type: 'string', minLength: 2, maxLength: 45, description: 'Short product-style name' },
    description: { type: 'string', minLength: 5, maxLength: 200, description: 'One plain sentence saying what it does' },
    matches: {
      type: 'array', minItems: 1, maxItems: 10,
      items: { type: 'string', description: 'Chrome match pattern, e.g. https://example.com/*' },
    },
    css: { type: 'string', maxLength: 20000, description: 'Stylesheet to add, or an empty string' },
    js: { type: 'string', maxLength: 40000, description: 'JavaScript to run on the page, or an empty string' },
  },
};

// Providers ignore or choke on length limits, so those are enforced by our validator only.
export function schemaForModel(schema = SPEC_SCHEMA, { ordering = false } = {}) {
  const drop = new Set(['minLength', 'maxLength', ...(ordering ? [] : ['propertyOrdering'])]);
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    return Object.fromEntries(Object.entries(node).filter(([k]) => !drop.has(k)).map(([k, v]) => [k, walk(v)]));
  };
  return walk(schema);
}
