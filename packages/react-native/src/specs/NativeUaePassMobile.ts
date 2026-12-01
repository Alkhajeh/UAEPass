import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  randomState(): string;
  downloadReview(
    id: string,
    document: string,
    approval: string,
    containerTag: number,
  ): Promise<string>;
  releaseReview(id: string): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('UaePassMobile');
