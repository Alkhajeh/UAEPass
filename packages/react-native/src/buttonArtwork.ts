import { artwork } from './artwork.generated';

export type ButtonContent =
  'signIn' | 'login' | 'registerAccount' | 'signUp' | 'authorize' | 'logoOnly';
export type ButtonShape = 'rounded' | 'fullyRounded' | 'squareCorners';
export type ButtonStyle = 'white' | 'whiteOutline' | 'black';
export type Content = ButtonContent | 'sign';
type InteractionState = 'active' | 'disabled' | 'pressed' | 'focused';

const snake = (name: string) => name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());

export function buttonArtwork(
  content: Content,
  locale: 'en' | 'ar',
  shape: ButtonShape,
  style: ButtonStyle,
  state: InteractionState,
): number {
  const family = content === 'logoOnly' ? 'icon' : snake(content) + '/' + locale;
  return artwork[family + '/' + snake(shape) + '_' + snake(style) + '_' + state];
}
