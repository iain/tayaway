import eslintConfigPrettier from 'eslint-config-prettier'
import pluginVue from 'eslint-plugin-vue'
import tseslint from 'typescript-eslint'
import vueParser from 'vue-eslint-parser'

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**'],
  },
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
      },
    },
  },
  {
    // A promise nobody awaits fails without anyone noticing, and a test's
    // assertion in one never counts. Mark a deliberate one with `void`.
    files: ['src/**/*.ts', 'src/**/*.vue'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        extraFileExtensions: ['.vue'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    // App code runs in the browser, where there is no `process`: a debug
    // write left in throws for every user, though tests, run in Node, pass
    files: ['src/**/*.ts', 'src/**/*.vue'],
    ignores: ['src/**/*.spec.ts', 'src/**/*.sim.ts', 'src/test/**'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'process',
          message: 'Not in the browser; use import.meta.env.',
        },
      ],
    },
  },
  eslintConfigPrettier
)
