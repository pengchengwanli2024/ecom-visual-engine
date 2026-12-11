import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiTarget = process.env.VITE_API_TARGET || "http://127.0.0.1:8001";
const wsTarget = apiTarget.replace(/^http/, "ws");
const devHost = process.env.VITE_HOST || "127.0.0.1";
const devPort = Number(process.env.VITE_PORT || 5173);

const proxy = {
  "/api": {
    target: apiTarget,
    changeOrigin: true,
    timeout: 0,
    proxyTimeout: 0,
  },
  "/media": { target: apiTarget, changeOrigin: true },
  "/ws": { target: wsTarget, ws: true },
};

const lanAllowedHosts =
  devHost === "0.0.0.0" || devHost === "::" ? true : undefined;

export default defineConfig({
  plugins: [react()],
  server: {
    host: devHost,
    port: devPort,
    allowedHosts: lanAllowedHosts,
    proxy,
  },
  preview: {
    host: devHost,
    port: 4173,
    allowedHosts: lanAllowedHosts,
    proxy,
  },
});
