const js = require("@eslint/js");
const globals = require("globals");

module.exports = [
  {
    ignores: ["build/**", "extension/vendor/**", "node_modules/**"]
  },
  js.configs.recommended,
  {
    files: ["extension/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.browser,
        browser: "readonly",
        chrome: "readonly",
        module: "readonly"
      }
    }
  },
  {
    files: ["scripts/**/*.js", "tests/**/*.js", "eslint.config.cjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: globals.node
    }
  }
];
