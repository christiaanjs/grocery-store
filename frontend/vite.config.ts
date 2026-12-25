/// <reference types="vitest" />
import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";
import { resolve } from "path";

// Staging installs as its own app, with its own name and icon, so it can't be mistaken for production.
const stagingIdentity: Plugin = {
  name: "staging-identity",
  transformIndexHtml: (html) =>
    process.env.VITE_APP_ENV === "staging"
      ? html
          .replace("<title>Grocery Store</title>", "<title>Grocery Staging</title>")
          .replace(/href="\/(manifest\.webmanifest|icon\.svg|apple-touch-icon\.png)"/g, 'href="/staging/$1"')
      : html,
};

export default defineConfig({
  plugins: [preact(), stagingIdentity],
  resolve: {
    alias: {
      react: resolve("node_modules/preact/compat"),
      "react-dom": resolve("node_modules/preact/compat"),
      "react/jsx-runtime": resolve("node_modules/preact/jsx-runtime"),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    environment: "node",
  },
});
