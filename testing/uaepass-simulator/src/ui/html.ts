const htmlEscapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => htmlEscapes[character] ?? character);
}

/** Markup that is safe to insert as is: built by `html`, or explicitly trusted with `trustedHtml`. */
export class SafeHtml {
  readonly #markup: string;

  constructor(markup: string) {
    this.#markup = markup;
  }

  toString(): string {
    return this.#markup;
  }
}

/** A value `html` can insert. Strings and numbers are escaped. Fragments are inserted as they are. */
export type HtmlValue = SafeHtml | string | number;

function render(value: HtmlValue): string {
  return value instanceof SafeHtml ? value.toString() : escapeHtml(String(value));
}

/**
 * Builds markup from a template, escaping every inserted string or number, so a value from a
 * request can never add markup. Nest fragments with another `html` template.
 */
export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  let markup = strings[0] ?? '';
  values.forEach((value, index) => {
    markup += render(value) + (strings[index + 1] ?? '');
  });
  return new SafeHtml(markup);
}

/** Joins fragments with a separator. */
export function joinHtml(fragments: readonly SafeHtml[], separator = ''): SafeHtml {
  return new SafeHtml(fragments.join(separator));
}

/** Marks markup the simulator wrote itself, such as its stylesheet and inline scripts, as safe. */
export function trustedHtml(markup: string): SafeHtml {
  return new SafeHtml(markup);
}

/** No markup, for the empty branch of a condition. */
export const noHtml = new SafeHtml('');
