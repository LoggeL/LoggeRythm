import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Cold audio and generated lyrics need the longest API client deadline.
  experimental: { proxyTimeout: 300_000 },
  // Pin the workspace root to this project to avoid Next.js inferring a
  // parent directory when multiple lockfiles exist on the machine.
  turbopack: {
    root: path.resolve(__dirname),
  },
  async redirects() {
    return [
      // Radio is part of Entdecken now; old links and bookmarks land on its stations.
      // Temporary (307), so browsers do not pin the move if /radio is ever reused.
      { source: "/radio", destination: "/genre#fuer-dich", permanent: false },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination:
          process.env.LR_API_PROXY ?? "http://127.0.0.1:8000/api/:path*",
      },
    ];
  },
};

export default nextConfig;
