import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "6mb" }, // archivos Excel de hasta 5 MB más el formulario
  },
};

export default nextConfig;
