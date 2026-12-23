import ts from "typescript-eslint";
export default ts.config(
  ...ts.configs.recommended,
  {
    rules: {
      "max-lines": ["error", 499],
      complexity: ["error", 20],
    },
  },
  {
    files: ["src/core/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "@aws-sdk/*",
            "fastify",
            "@fastify/*",
            "react",
            "commander",
            "@inquirer/*",
            "../**",
          ],
        },
      ],
    },
  },
  {
    files: ["web/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "node:*",
            "@aws-sdk/*",
            "**/src/server/**",
            "**/src/storage/**",
            "**/src/cli/**",
          ],
        },
      ],
    },
  },
);
