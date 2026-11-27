import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { roleSchemas, roleKey, rulesSchema, type Binding } from '@radar/contracts';

function digest(text: string) {
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n')).digest('hex').slice(0, 16);
}
export function jsonVersion(value: unknown) {
  return digest(
    JSON.stringify(value, (_key, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : typeof v === 'string'
          ? v.replace(/\r\n?/g, '\n')
          : v,
    ),
  );
}
export function loadRules(workspace?: string) {
  let text: string | undefined;
  if (workspace)
    try {
      text = readFileSync(join(workspace, 'rules.json'), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  const contents =
    text ?? readFileSync(new URL('../rules/default-v1.json', import.meta.url), 'utf8');
  const raw: unknown = JSON.parse(contents.replace(/^\uFEFF/, ''));
  const rules = rulesSchema.parse(raw);
  return { rules, rules_version: rules.rules_version + '-' + jsonVersion(raw) };
}
export function expandPrompt(
  source: string,
  common: (name: string) => string,
  schema: unknown,
  rules_version: string,
) {
  const body = source
    .replace(/<!--\s*@include\s+([^>]*?)\s*-->/g, (_match, name: string) => {
      if (!['common-boundaries.md', 'common-output.md'].includes(name))
        throw new Error('Unknown prompt include');
      return common(name);
    })
    .replace(/\r\n?/g, '\n');
  if (/<!--\s*@include/.test(body)) throw new Error('Recursive or invalid include');
  const versions = {
    prompt_version: digest(body),
    schema_version: jsonVersion(schema),
    rules_version,
  };
  const developerInstructions = body.replace(
    /\{\{(prompt_version|schema_version|rules_version)\}\}/g,
    (_m, k: keyof typeof versions) => versions[k],
  );
  if (developerInstructions.includes('{{') || developerInstructions.includes('}}'))
    throw new Error('Unresolved prompt placeholder');
  return { ...versions, developerInstructions };
}
export function modelOutputSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, {
    target: 'draft-7',
    override: ({ jsonSchema: node }) => {
      if (!Array.isArray(node.items)) return;
      const rest = node.additionalItems;
      const positions = rest === false ? node.items : [...node.items, rest ?? {}];
      const item = positions[0] ?? {};
      if (!positions.every((position) => isDeepStrictEqual(position, item)))
        throw new Error('Heterogeneous tuples cannot be represented in a model output schema');
      // Zod supplies minItems/maxItems, including the bounds for optional positions.
      node.items = item;
      delete node.additionalItems;
    },
  });
}
export function rolePrompt(binding: Pick<Binding, 'role' | 'variant'>, rulesVersion: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}-[a-f0-9]{16}$/.test(rulesVersion))
    throw new Error('Invalid rules fingerprint');
  const key = roleKey(binding);
  const read = (name: string) =>
    readFileSync(new URL('../prompts/' + name, import.meta.url), 'utf8');
  const outputSchema = modelOutputSchema(roleSchemas[key]);
  return { ...expandPrompt(read(key + '.md'), read, outputSchema, rulesVersion), outputSchema };
}
