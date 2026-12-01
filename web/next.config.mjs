/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    // Optional same-origin preview proxy: never ship credentials in a public
    // NEXT_PUBLIC_* variable or require a second ngrok endpoint for the API.
    return process.env.NEXUS_API_PROXY_TARGET
      ? [{ source: "/api/v1/:path*", destination: `${process.env.NEXUS_API_PROXY_TARGET}/api/v1/:path*` }]
      : [];
  },
};

export default nextConfig;
