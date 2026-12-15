import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/app/api/**/dal.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message: "Compose HttpClient from @/lib/http/client instead of raw fetch.",
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["next/*", "react", "react/*"], message: "DAL must stay framework-agnostic." },
            { group: ["@/lib/cache/*", "./cache", "../**/cache", "@/app/api/*/cache"], message: "DAL stays uncached; move caching to service.ts." },
            { group: ["@/lib/api/client-fetch"], message: "DAL must compose HttpClient from @/lib/http/client, not browser bffFetch." },
            { group: ["@/app/api/*/dal"], message: "Do not import another feature DAL directly." },
          ],
        },
      ],
    },
  },
  {
    files: ["src/app/api/**/service.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["next/*", "react", "react/*"], message: "Service must stay framework-agnostic; inject CachePort instead." },
            { group: ["@/app/api/*/dal"], message: "Compose another feature via its service.ts, never its dal.ts." },
          ],
        },
      ],
    },
  },
  {
    files: [
      "src/features/**/actions/server-actions.ts",
      "src/features/**/actions/client-actions.ts",
      "src/app/api/**/route.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["./dal", "../dal", "@/app/api/*/dal"], message: "Entry boundaries must call service.ts, never dal.ts directly." },
            { group: ["./cache", "../cache", "@/app/api/*/cache", "@/lib/cache/tags"], message: "Entry boundaries must delegate data caching and tag invalidation to service.ts." },
          ],
        },
      ],
    },
  },
  {
    files: ["src/features/**/actions/client-actions.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message: "Use bffFetch from @/lib/api/client-fetch instead of raw fetch in client-actions.ts.",
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/app/api/*/service", "@/app/api/*/dal", "@/app/api/*/cache"], message: "client-actions.ts runs in the browser and must call HTTP routes via bffFetch, never server modules." },
            { group: ["@/lib/http/client"], message: "Use bffFetch from @/lib/api/client-fetch in browser code; @/lib/http/client is for server DALs." },
          ],
        },
      ],
    },
  },
  {
    files: ["src/features/**/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/app/api/*/dal",
                "@/app/api/*/service",
                "@/app/api/*/cache",
                "../dal",
                "../service",
                "../cache",
              ],
              message: "UI components may import only types, dto, and actions/{server-actions,client-actions}.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/app/api/**/types.ts", "src/features/**/types.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["./dal", "./service", "./cache", "./route", "./actions/*", "@/db", "@/db/*"],
              message: "types.ts must stay pure interfaces with zero runtime or database schema imports.",
            },
          ],
        },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
