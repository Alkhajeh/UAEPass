import data from '../vector-assets/button-vectors.json';
import { buttonLabels } from './buttonLabels.generated';

interface Catalog {
  fragments: string[];
  drawings: [number, number, number[]][];
  variants: Record<string, number>;
}
const catalog = data as unknown as Catalog;

export type ButtonContent =
  'signIn' | 'login' | 'registerAccount' | 'signUp' | 'authorize' | 'logoOnly';
export type ButtonShape = 'rounded' | 'fullyRounded' | 'squareCorners';
export type ButtonVariant = 'white' | 'whiteOutline' | 'black';
export type Content = ButtonContent | 'sign';
export type ButtonState = 'active' | 'disabled' | 'pressed' | 'focused';

const snake = (name: string) => name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());

export function buttonLabel(
  content: Content,
  locale: 'en' | 'ar',
): { readonly text: string; readonly width: number } {
  return buttonLabels[content === 'logoOnly' ? 'signIn' : content][locale];
}

export function buttonArtwork(
  content: Content,
  locale: 'en' | 'ar',
  shape: ButtonShape,
  variant: ButtonVariant,
  state: ButtonState,
) {
  const family = content === 'logoOnly' ? 'icon' : snake(content) + '/' + locale;
  const key = family + '/' + snake(shape) + '_' + snake(variant) + '_' + state;
  const [, , parts] = catalog.drawings[catalog.variants[key]];
  return parts.map((index) => catalog.fragments[index]).join('');
}
