import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  isInstalled(staging: boolean): Promise<boolean>;
  launch(url: string): Promise<boolean>;
}

export default TurboModuleRegistry.get<Spec>('UaePassHandoffAndroid');
