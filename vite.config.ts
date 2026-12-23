import { jsxLocPlugin } from "@builder.io/vite-plugin-jsx-loc";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { getAnalyticsConfig, type AnalyticsEnv } from "./shared/analyticsConfig";

function vitePluginOptionalAnalytics(env: AnalyticsEnv): Plugin {
  const analytics = getAnalyticsConfig(env);

  return {
    name: "optional-analytics",
    apply: "build",
    transformIndexHtml(html) {
      if (!analytics) {
        return html;
      }

      return {
        html,
        tags: [
          {
            tag: "script",
            attrs: {
              defer: true,
              src: `${analytics.endpoint}/umami`,
              "data-website-id": analytics.websiteId,
            },
            injectTo: "body",
          },
        ],
      };
    },
  };
}

/**
 * Keeps the staff-only Tilawa listener out of a build that did not ask for it.
 *
 * Vite writes a worker's files as soon as it reads the code that starts it,
 * even when that code is then dropped as unreachable. So the panel is replaced
 * by nothing before it is read.
 */
function vitePluginTilawaShadow(enabled: boolean): Plugin {
  const empty = "\0tilawa-shadow-off";
  return {
    name: "tilawa-shadow",
    apply: "build",
    enforce: "pre",
    resolveId: (id) => (!enabled && id.endsWith("/shadow/TilawaShadowPanel") ? empty : null),
    load: (id) => (id === empty ? "export default null;" : null),
  };
}

export default defineConfig(({ command, mode }) => {
  const projectRoot = import.meta.dirname;
  const env = { ...process.env, ...loadEnv(mode, projectRoot, "") };
  const isBuild = command === "build";
  const plugins = [
    react(),
    tailwindcss(),
    vitePluginOptionalAnalytics(env),
    vitePluginTilawaShadow(env.VITE_TILAWA_SHADOW === "1"),
    ...(isBuild ? [] : [jsxLocPlugin()]),
  ];

  return {
    plugins,
    define: {
      // Vercel says which deployment it is building. Preview only, so what the
      // phone-test box shows can never reach a production build.
      "import.meta.env.VITE_PREVIEW_DIAGNOSTICS": JSON.stringify(process.env.VERCEL_ENV === "preview" ? "1" : ""),
    },
    resolve: {
      alias: {
        "@": path.resolve(projectRoot, "client", "src"),
        "@shared": path.resolve(projectRoot, "shared"),
        "@locales": path.resolve(projectRoot, "locales"),
        "@assets": path.resolve(projectRoot, "attached_assets"),
        // Tilawa imports ONNX Runtime's largest build. The model runs on WASM
        // only, and the WASM-only build is half the download. This variant loads
        // its runtime from our Tilawa folder instead of bundling a second copy.
        "onnxruntime-web/all": path.resolve(projectRoot, "node_modules/onnxruntime-web/dist/ort.wasm.min.mjs"),
      },
    },
    worker: { format: "es" },
    envDir: path.resolve(projectRoot),
    root: path.resolve(projectRoot, "client"),
    publicDir: path.resolve(projectRoot, "client", "public"),
    build: {
      outDir: path.resolve(projectRoot, "dist/public"),
      emptyOutDir: true,
    },
    server: {
      host: true,
      allowedHosts: [
        ".manuspre.computer",
        ".manus.computer",
        ".manus-asia.computer",
        ".manuscomputer.ai",
        ".manusvm.computer",
        "localhost",
        "127.0.0.1",
      ],
      fs: {
        strict: true,
        deny: ["**/.*"],
      },
    },
  };
});

