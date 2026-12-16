import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const appUrl = process.env.APP_URL?.trim();

  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
    ...(appUrl
      ? {
          host: appUrl,
        }
      : {}),
  };
}
