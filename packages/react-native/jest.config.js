module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/test/**/*.test.tsx'],
  moduleNameMapper: { '\\.png$': '<rootDir>/test/image.cjs' },
  modulePathIgnorePatterns: ['<rootDir>/example/', '<rootDir>/dist/'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|@testing-library/react-native|test-renderer)/)',
  ],
};
