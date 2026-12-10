import type { NextConfig } from "next";
import { ADMIN_ORIGIN } from "./lib/admin-origin";

const nextConfig: NextConfig = {
  // `potrace` (and its Jimp dependency) does internal `instanceof` checks
  // against its own classes; bundling it re-wraps those exports and breaks
  // that check ("Right-hand side of 'instanceof' is not callable"). Leaving
  // it as a plain Node `require()` — exactly what this option is for —
  // avoids the rewrite. Only used server-side, in lib/laser-export.ts.
  //
  // `rhino3dm` (lib/rhino-export.ts) is WASM that finds its own .wasm file
  // next to itself at load time; bundled, that lookup breaks.
  serverExternalPackages: ["potrace", "rhino3dm"],
  // It reads rhino3dm.wasm from disk rather than importing it, so file
  // tracing can't see it: without this the 3DM fails on Vercel only.
  outputFileTracingIncludes: {
    "/api/export-laser": ["./node_modules/rhino3dm/rhino3dm.wasm"],
    "/api/production-files": ["./node_modules/rhino3dm/rhino3dm.wasm"],
    "/api/shopify/orders-create": ["./node_modules/rhino3dm/rhino3dm.wasm"],
  },
  // The admin panel (admin/) is its own app, deployed as its own Vercel
  // project, and served here at /admin: every request under it is handed on.
  // Who may show these pages in a frame: the shop customer's page only on
  // the Shopify store (and here), everything else only here.
  async headers() {
    const shop = process.env.SHOP_ORIGINS || "https://shoptruetribute.com https://knbbbh-1p.myshopify.com";
    return [
      { source: "/try", headers: [{ key: "Content-Security-Policy", value: `frame-ancestors 'self' ${shop.replace(/,/g, " ")}` }] },
      { source: "/((?!try).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'self'" }] },
    ];
  },
  async rewrites() {
    const admin = ADMIN_ORIGIN;
    return [
      { source: "/admin", destination: `${admin}/admin` },
      { source: "/admin/:path+", destination: `${admin}/admin/:path+` },
    ];
  },
};

export default nextConfig;
