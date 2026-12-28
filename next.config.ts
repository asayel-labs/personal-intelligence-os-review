import type { NextConfig } from "next";

// Security headers. A nonce-based CSP would force every route to render
// dynamically and drop the prerendered shells (Next 16 CSP guide), so this uses the documented
// policy without nonces: inline scripts/styles are allowed for Next's own bootstrap, everything else
// is locked down — no framing (clickjacking of destructive confirms), no plugins, no foreign
// origins for scripts, fonts, images, forms or fetches (the browser only ever talks to this app;
// Supabase and the AI provider are reached from the server).
const isDev = process.env.NODE_ENV === "development";
const onVercel = Boolean(process.env.VERCEL);
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self' blob:", // blob: only for the glTF loader reading images embedded in the scene models
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(onVercel ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(onVercel ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  // create-next-app 16.4 defaults: caching is explicit opt-in via "use cache".
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The scenes' people never change in place: a new model gets a new file name.
      { source: "/models/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
    ];
  },
  // The separate 3D "world" became the screens themselves; old links land on the same mind.
  async redirects() {
    return [{ source: "/:lang(ar|en)/world", destination: "/:lang", permanent: false }];
  },
  experimental: {
    // Knowledge Inbox uploads: files ≤ 4 MiB travel in one Server Action request.
    // 4.5 MB is the platform's request-body limit on Vercel; the action itself enforces 4 MiB.
    serverActions: { bodySizeLimit: "4.5mb" },
    // proxy.ts runs on every page request and buffers the body; above this size Next would pass a
    // truncated body on (default 10 MB), so it must match the action limit.
    proxyClientMaxBodySize: "4.5mb",
  },
};

export default nextConfig;
