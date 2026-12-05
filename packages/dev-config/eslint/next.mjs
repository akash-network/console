// @ts-check
import importPlugin from "eslint-plugin-import";
import jsxA11y from "eslint-plugin-jsx-a11y";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { createRequire } from "node:module";

import tsConfig from "./typescript.mjs";

/** required, not imported: the package sets __esModule, so an ESM default import gets its `default` export instead of the plugin under bun */
const nextPlugin = createRequire(import.meta.url)("@next/eslint-plugin-next");

/**
 * The rules of eslint-config-next's `next/core-web-vitals`, written as flat config. That preset is eslintrc-only, and
 * loading it through FlatCompat breaks under bun lint (import-fresh needs Node's Module#require).
 */
export const nextConfigs = [
  react.configs.flat.recommended,
  reactHooks.configs["recommended-latest"],
  nextPlugin.flatConfig.coreWebVitals,
  {
    plugins: { import: importPlugin, "jsx-a11y": jsxA11y },
    languageOptions: {
      globals: { ...globals.browser, ...globals.node }
    },
    settings: {
      react: { version: "detect" }
    },
    rules: {
      "import/no-anonymous-default-export": "warn",
      "react/no-unknown-property": "off",
      "react/react-in-jsx-scope": "off",
      "react/prop-types": "off",
      "jsx-a11y/alt-text": ["warn", { elements: ["img"], img: ["Image"] }],
      "jsx-a11y/aria-props": "warn",
      "jsx-a11y/aria-proptypes": "warn",
      "jsx-a11y/aria-unsupported-elements": "warn",
      "jsx-a11y/role-has-required-aria-props": "warn",
      "jsx-a11y/role-supports-aria-props": "warn",
      "react/jsx-no-target-blank": "off"
    }
  }
];

export const nextParitySettings = {
  next: { rootDir: "." },
  "import-x/ignore": ["react"]
};

export const nextParityRules = {
  "react/no-unescaped-entities": "warn",
  "react-hooks/exhaustive-deps": "warn",
  "import/no-anonymous-default-export": "warn",
  "react/display-name": "off"
};

export default [
  ...tsConfig,
  ...nextConfigs.map(config => ({ ...config, files: ["**/*.ts", "**/*.tsx"] })),
  {
    files: ["**/*.ts", "**/*.tsx"],
    settings: nextParitySettings,
    rules: nextParityRules
  }
];
