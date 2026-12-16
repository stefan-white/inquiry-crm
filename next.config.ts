import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  ...(process.env.CRM_LOCAL_LOW_DISK === "1" && {
    experimental: { turbopackFileSystemCacheForBuild: false, cpus: 2 },
  }),
  agentRules: false,
  poweredByHeader: false,
  async redirects() {
    return [
      { source: "/console", destination: "/console/users", permanent: false },
      { source: "/dashboard/customers/:id/relations", destination: "/dashboard/customers/:id", permanent: false },
      { source: "/dashboard/customers/mail/:id", destination: "/dashboard/customers/mail-:id", permanent: false },
      { source: "/dashboard/pending", destination: "/dashboard/followups", permanent: false },
      { source: "/dashboard/team", destination: "/dashboard/customers?view=board", permanent: false },
      { source: "/dashboard/industry/:path*", destination: "/dashboard/customers?view=board", permanent: false },
      { source: "/dashboard/project-mail/:path*", destination: "/dashboard/customers?view=board", permanent: false },
      { source: "/dashboard/mail", destination: "/dashboard/mail/settings", permanent: false },
      { source: "/dashboard/mail/inquiries", destination: "/dashboard", permanent: false },
      { source: "/console/quotas", destination: "/console/users", permanent: false },
      { source: "/console/ai-records", destination: "/console/users", permanent: false },
      { source: "/register", destination: "/login", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
