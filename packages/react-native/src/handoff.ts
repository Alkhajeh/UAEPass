import { Linking, Platform } from 'react-native';
import Android from './specs/NativeUaePassHandoffAndroid';

export async function isInstalled(staging: boolean): Promise<boolean> {
  if (Platform.OS === 'ios') return Linking.canOpenURL(staging ? 'uaepassstg://' : 'uaepass://');
  return !!(await Android?.isInstalled(staging));
}

export async function launch(url: string): Promise<boolean> {
  if (Platform.OS === 'ios') {
    await Linking.openURL(url);
    return true;
  }
  return !!(await Android?.launch(url));
}
