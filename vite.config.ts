import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";

function copyStaticPortalAssets() {
  return {
    name: "copy-darkvault-portal-assets",
    closeBundle() {
      const distDir = path.resolve("dist");
      if (!fs.existsSync(distDir)) return;
      for (const file of ["preview.jpg", "README.md", "LICENSE"]) {
        const src = path.resolve(file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(distDir, file));
        }
      }
    },
  };
}

function serveStaticTextDocs() {
  const middleware = (req, res, next) => {
    const urlPath = (req.url || "").split("?")[0];
    if (urlPath === "/LICENSE" || urlPath === "/README.md") {
      const target = path.resolve(urlPath.slice(1));
      if (fs.existsSync(target)) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(fs.readFileSync(target, "utf8"));
        return;
      }
    }
    next();
  };
  return {
    name: "serve-darkvault-text-docs",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  server: {
    port: 3000,
    host: "0.0.0.0",
    strictPort: true,
    allowedHosts: true,
    hmr: false,
  },
  preview: {
    port: 3000,
    host: "0.0.0.0",
    allowedHosts: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  plugins: [serveStaticTextDocs(), copyStaticPortalAssets()],
});
