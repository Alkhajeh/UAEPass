## Unreleased

- Add React Native 0.89.1 support alongside 0.88.1 and update the Expo example to SDK 59 beta.

## 0.2.0

- Add `UaePassFaceVerificationClient` for facial transaction confirmation on Android and iOS.

## 0.1.1

- Document separate Expo and bare React Native setup paths and the shared sign-in and signing flows.

## 0.1.0

- Add UAE PASS sign-in and logout on Android and iOS, including app handoff, embedded-browser fallback, and authorization code exchange through the host backend.
- Add signing approval with in-app PDF review for signing jobs created by the host backend.
- Add official English and Arabic sign-in and signing buttons and an Expo config plugin for callback registration.
- Share the vector catalog with Flutter and expose `UaePassButtonArtwork` for static previews. Replace direct PNG imports with SDK components. Bare apps must declare a compatible `react-native-svg` peer (`^15.16.0`), install iOS pods, and rebuild.
