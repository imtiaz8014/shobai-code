import typescriptEslint from "@typescript-eslint/eslint-plugin"
import tsParser from "@typescript-eslint/parser"

export default [
  {
    files: ["**/*.ts"],
  },
  {
    plugins: {
      "@typescript-eslint": typescriptEslint,
    },

    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: "module",
    },

    rules: {
      "@typescript-eslint/naming-convention": [
        "warn",
        {
          selector: "import",
          format: ["camelCase", "PascalCase"],
        },
      ],

      // The repository's style (root prettier config and AGENTS.md): no semicolons, brace-less early returns.
      curly: ["warn", "multi-or-nest", "consistent"],
      eqeqeq: "warn",
      "no-throw-literal": "warn",
    },
  },
]
