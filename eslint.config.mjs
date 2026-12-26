import angular from "angular-eslint";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/",
      "src-tauri/",
      ".tools/",
      ".angular/",
      "test-results/",
    ],
  },
  {
    files: ["src/**/*.{ts,tsx}", "tests/**/*.ts", "rescue/ui/**/*.ts"],
    extends: [
      ...tseslint.configs.recommended,
      ...angular.configs.tsRecommended,
    ],
    processor: angular.processInlineTemplates,
    rules: {
      // An underscore marks a value that is ignored on purpose.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // The ledger's `toggle` output predates the DOM event of the same name.
      "@angular-eslint/no-output-native": "off",
    },
  },
  {
    // Bridge responses are loosely typed in the end-to-end fixtures.
    files: ["tests/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: ["src/**/*.html"],
    extends: [
      ...angular.configs.templateRecommended,
      ...angular.configs.templateAccessibility,
    ],
    rules: {
      // These containers only listen to keys pressed in the controls they hold.
      "@angular-eslint/template/interactive-supports-focus": "off",
      // The first field of the opening assistant takes the focus.
      "@angular-eslint/template/no-autofocus": "off",
    },
  },
);
