import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@inlet/core"],
  reactStrictMode: true,
};

export default config;
