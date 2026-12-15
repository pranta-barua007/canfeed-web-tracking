import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'www.google.com',
      },
    ],
  },
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Tree-shake lucide-react barrel at build time — eliminates ~200-800ms dev startup cost.
    // See: vercel-react-best-practices §2.1 (Avoid Barrel File Imports)
    // optimizePackageImports: ["lucide-react"],
    turbopackRustReactCompiler: true,
  },
};

export default nextConfig;
