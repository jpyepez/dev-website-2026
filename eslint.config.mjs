// ESLint runs only the oracle rules (`bun run lint:oracles`). The repo's own lint is oxlint.
import oracles from "@tanstack/eslint-plugin-oracles";
import tsParser from "@typescript-eslint/parser";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tsParser } },
  oracles.configs.recommended,
  oracles.configs.production,
];
