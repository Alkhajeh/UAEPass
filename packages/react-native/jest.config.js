module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/test/**/*.test.tsx'],
  modulePathIgnorePatterns: ['<rootDir>/example/', '<rootDir>/dist/'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|react-native-url-polyfill|@react-native(-community)?|@testing-library/react-native|test-renderer)/)',
  ],
};
