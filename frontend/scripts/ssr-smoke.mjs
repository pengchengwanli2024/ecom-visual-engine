import { fileURLToPath } from "node:url";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";

const storage = new Map();
globalThis.localStorage = {
  getItem(key) {
    return storage.has(key) ? storage.get(key) : null;
  },
  setItem(key, value) {
    storage.set(key, String(value));
  },
  removeItem(key) {
    storage.delete(key);
  },
  clear() {
    storage.clear();
  },
};

const root = fileURLToPath(new URL("..", import.meta.url));
const server = await createServer({
  root,
  appType: "custom",
  server: { middlewareMode: true },
  optimizeDeps: { noDiscovery: true, include: [] },
});

const cases = [
  ["App", "/src/App.tsx", "default"],
  ["MatrixBoardView", "/src/components/MatrixBoardView.tsx", "MatrixBoardView"],
  ["NodeCanvasView", "/src/components/NodeCanvasView.tsx", "NodeCanvasView"],
  ["BrandLibraryView", "/src/components/BrandLibraryView.tsx", "BrandLibraryView"],
  ["AssetLibraryView", "/src/components/AssetLibraryView.tsx", "AssetLibraryView"],
  ["SettingsAdminView", "/src/components/SettingsAdminView.tsx", "SettingsAdminView"],
  ["NewSkuModal", "/src/components/NewSkuModal.tsx", "NewSkuModal"],
  ["CollaborationDrawer", "/src/components/CollaborationDrawer.tsx", "CollaborationDrawer"],
  ["AuthAccountModal", "/src/components/AuthAccountModal.tsx", "AuthAccountModal"],
  ["CommandPaletteModal", "/src/components/CommandPaletteModal.tsx", "CommandPaletteModal"],
];

try {
  for (const [name, path, exportName] of cases) {
    const module = await server.ssrLoadModule(path);
    const component = module[exportName];
    if (typeof component !== "function") {
      throw new Error(`${name} export ${exportName} is not a React component`);
    }
    const props =
      name === "CommandPaletteModal"
        ? { open: false, onClose() {} }
        : {};
    const html = renderToString(React.createElement(component, props));
    if (typeof html !== "string") {
      throw new Error(`${name} did not render to a string`);
    }
    console.log(`SSR ${name}: OK (${html.length} chars)`);
  }
} finally {
  await server.close();
}
