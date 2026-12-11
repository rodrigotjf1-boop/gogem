// ESLint (flat-free, classic config) para apps/api — NestJS + TypeScript.
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    project: 'tsconfig.json',
    tsconfigRootDir: __dirname,
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint/eslint-plugin'],
  extends: [
    'plugin:@typescript-eslint/recommended',
    'plugin:prettier/recommended',
  ],
  env: {
    node: true,
  },
  // `src/dms/integracao-dms.ts` é a CÓPIA do pacote comum da DMS (hub, ADR-002): não se edita aqui,
  // nem para o formato — muda no hub e se copia de novo.
  ignorePatterns: [
    '.eslintrc.cjs',
    'dist',
    'node_modules',
    'src/dms/integracao-dms.ts',
  ],
  rules: {
    '@typescript-eslint/interface-name-prefix': 'off',
    '@typescript-eslint/explicit-function-return-type': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/no-explicit-any': 'off',
  },
};
