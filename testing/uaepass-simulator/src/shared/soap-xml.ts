export interface XmlElement {
  qualified: string;
  namespace: string;
  local: string;
  namespaces: Map<string, string>;
  /** Attribute values keyed by namespace URI, NUL, and local name. */
  attributes: Map<string, string>;
  children: XmlElement[];
  text: string;
}

const xmlName = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xmlNamespace = 'http://www.w3.org/XML/1998/namespace';

function decode(text: string): string {
  return text.replace(/&([^;&]+);|&/g, (_, entity: string | undefined) => {
    if (entity !== undefined && Object.hasOwn(entities, entity)) return entities[entity] as string;
    if (entity !== undefined && /^#(?:x[0-9a-fA-F]+|[0-9]+)$/.test(entity)) {
      const point = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (point === 9 || point === 10 || point === 13 ||
          (point >= 32 && point <= 0x10FFFF && !(point >= 0xD800 && point <= 0xDFFF))) return String.fromCodePoint(point);
    }
    throw new Error('Invalid XML entity.');
  });
}

function expanded(name: string, namespaces: Map<string, string>, attribute = false): [string, string] {
  if (!xmlName.test(name)) throw new Error('Invalid XML name.');
  const [prefix, local] = name.split(':') as [string, string?];
  if (local === undefined) return [attribute ? '' : namespaces.get('') ?? '', name];
  const namespace = namespaces.get(prefix);
  if (namespace === undefined) throw new Error('Unbound XML prefix.');
  return [namespace, local];
}

function readStartTag(source: string, parent: XmlElement | undefined): XmlElement {
  const qualified = /^\S+/.exec(source)?.[0];
  if (!qualified || !xmlName.test(qualified)) throw new Error('Invalid XML start tag.');
  const attributes = new Map<string, string>();
  const attributePattern = /\s+([^\s=]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/gy;
  let position = qualified.length;
  while (source.slice(position).trim()) {
    attributePattern.lastIndex = position;
    const match = attributePattern.exec(source);
    const name = match?.[1];
    if (!match || !name || !xmlName.test(name) || attributes.has(name)) throw new Error('Invalid XML attribute.');
    attributes.set(name, decode(match[2] ?? match[3] ?? ''));
    position = attributePattern.lastIndex;
  }
  const namespaces = new Map(parent?.namespaces ?? [['xml', xmlNamespace]]);
  for (const [name, value] of attributes) {
    if (name === 'xmlns') namespaces.set('', value);
    else if (name.startsWith('xmlns:')) namespaces.set(name.slice(6), value);
  }
  const [namespace, local] = expanded(qualified, namespaces);
  const resolved = new Map();
  for (const [name, value] of attributes) {
    if (name === 'xmlns' || name.startsWith('xmlns:')) continue;
    const [uri, localName] = expanded(name, namespaces, true);
    const key = uri + '\0' + localName;
    if (resolved.has(key)) throw new Error('Duplicate XML attribute.');
    resolved.set(key, value);
  }
  return { qualified, namespace, local, namespaces, attributes: resolved, children: [], text: '' };
}

// The simulator only needs elements, attributes and text. Declarations that can
// load or expand external entities are outside the supported SOAP subset.
export function readSoapXml(source: string, { allowMissingEnvelopeEnd = false } = {}): XmlElement | undefined {
  const tokens = /<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>|<\?[^]*?\?>|<(?:"[^"]*"|'[^']*'|[^"'<>])*>|[^<]+/gy;
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let position = 0;
  try {
    while (position < source.length) {
      tokens.lastIndex = position;
      const match = tokens.exec(source);
      if (!match) return undefined;
      const [token] = match;
      position = tokens.lastIndex;
      if (token.startsWith('<!--') || token.startsWith('<?')) continue;
      const parent = stack.at(-1);
      if (token.startsWith('</')) {
        if (!parent || token.slice(2, -1).trim() !== parent.qualified) return undefined;
        stack.pop();
      } else if (token.startsWith('<![CDATA[')) {
        if (!parent) return undefined;
        parent.text += token.slice(9, -3);
      } else if (token.startsWith('<')) {
        const empty = token.endsWith('/>');
        const element = readStartTag(token.slice(1, empty ? -2 : -1), parent);
        if (parent) parent.children.push(element);
        else if (root) return undefined;
        else root = element;
        if (!empty) stack.push(element);
      } else if (parent) {
        parent.text += decode(token);
      } else if (token.trim()) {
        return undefined;
      }
    }
    if (stack.length === 0 || (allowMissingEnvelopeEnd && stack.length === 1 && root?.local === 'Envelope')) return root;
    return undefined;
  } catch {
    return undefined;
  }
}

export function xmlChild(element: XmlElement | undefined, namespace: string, name: string): XmlElement | undefined {
  const matches = element?.children.filter(child => child.namespace === namespace && child.local === name);
  return matches?.length === 1 ? matches[0] : undefined;
}

export const xmlAttribute = (element: XmlElement | undefined, name: string): string | undefined => element?.attributes.get('\0' + name);

const xmlEscapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\r': '&#13;' };

export function escapeXml(value: string): string {
  return value.replace(/[&<>"'\r]/g, (character) => xmlEscapes[character] ?? character);
}
