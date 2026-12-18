/** @type {import('next').NextConfig} */
const nextConfig = {
  // Production serving (npm start): gzip responses explicitly; static chunks
  // already/properly get immutable caching from Next's defaults.
  compress: true,
  poweredByHeader: false,
  async rewrites() {
    // Optional same-origin preview proxy: never ship credentials in a public
    // NEXT_PUBLIC_* variable or require a second ngrok endpoint for the API.
    return process.env.NEXUS_API_PROXY_TARGET
      ? [
          { source: "/api/v1/:path*", destination: `${process.env.NEXUS_API_PROXY_TARGET}/api/v1/:path*` },
          // Meta reaches the same public origin as the web app. Forward webhook
          // verification and signed POSTs to the API without a second tunnel.
          { source: "/webhooks/:path*", destination: `${process.env.NEXUS_API_PROXY_TARGET}/webhooks/:path*` },
        ]
      : [];
  },
};

export default nextConfig;
