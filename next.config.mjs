const supabaseHostname = process.env.NEXT_PUBLIC_SUPABASE_URL
  ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname
  : undefined;

/** @type {import('next').NextConfig} */
const nextConfig = {
  // `next dev` would otherwise write its own instructions into AGENTS.md, which is this project's reviewed policy.
  agentRules: false,
  experimental: { agentUpgrade: false },
  devIndicators: false, // the dev-only badge sits on top of the narrow sidebar's expand button
  images: {
    remotePatterns: supabaseHostname
      ? [
          {
            protocol: "https",
            hostname: supabaseHostname,
            pathname: "/storage/v1/object/public/**",
          },
        ]
      : [],
  },
};

export default nextConfig;
