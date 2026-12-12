/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Cliente do canal ao vivo do SondeHub (sondehubLive.ts): carregado do node_modules.
  serverExternalPackages: ['mqtt'],
  outputFileTracingIncludes: {
    '/api/telegram-test': ['./public/fonts/Assistant.ttf'],
    '/api/telegram-notify': ['./public/fonts/Assistant.ttf'],
    '/api/poll': ['./public/fonts/Assistant.ttf'],
  },
}

module.exports = nextConfig
