import { UaePassClient, UaePassSigningClient } from '@alkhajeh/uaepass-react-native';
export const callbackScheme = 'ae.example.uaepass.rndemo';
export const configuration = {
  environment: 'staging' as const,
  clientId: 'sandbox_stage',
  redirectUri: process.env.EXPO_PUBLIC_UAEPASS_REDIRECT_URI ?? 'https://localhost:8000',
  callbackScheme,
};
export const client = new UaePassClient(configuration);
export const signing = new UaePassSigningClient('staging');
