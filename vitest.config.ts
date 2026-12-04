import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { configDefaults, defineConfig } from "vitest/config";

// React's test APIs require its development build, even in a production shell.
process.env.NODE_ENV = "test";

const appDir = path.resolve(__dirname, "packages/app");
const appNodeModules = path.resolve(appDir, "node_modules");
const rootNodeModules = path.resolve(__dirname, "node_modules");
const resolvePackageEntry = (packageName: string) => {
  const appPackagePath = path.resolve(appNodeModules, packageName);
  return fs.existsSync(appPackagePath)
    ? appPackagePath
    : path.resolve(rootNodeModules, packageName);
};

export default defineConfig({
  plugins: [
    {
      name: "bundle-expo-runtime",
      async transform(_source, id) {
        if (!id.endsWith("/expo/src/winter/runtime.ts")) return;
        const result = await build({
          entryPoints: [id],
          bundle: true,
          format: "esm",
          platform: "neutral",
          define: { __DEV__: "false" },
          write: false,
        });
        return { code: result.outputFiles[0].text, map: null };
      },
    },
    {
      name: "bundle-i18n-resources",
      async transform(_source, id) {
        if (path.resolve(id) !== path.resolve(appDir, "src/i18n/i18next.ts")) return;
        const result = await build({
          entryPoints: [id],
          bundle: true,
          format: "esm",
          platform: "neutral",
          external: ["i18next", "react-i18next"],
          write: false,
        });
        return { code: result.outputFiles[0].text, map: null };
      },
    },
  ],
  define: {
    __DEV__: "false",
  },
  resolve: {
    extensions: [
      ".web.mjs",
      ".web.js",
      ".web.mts",
      ".web.ts",
      ".web.jsx",
      ".web.tsx",
      ".mjs",
      ".js",
      ".mts",
      ".ts",
      ".jsx",
      ".tsx",
      ".json",
    ],
    alias: [
      {
        find: /^@getpaseo\/relay\/e2ee$/,
        replacement: path.resolve(__dirname, "packages/relay/src/e2ee.ts"),
      },
      {
        find: /^@getpaseo\/relay$/,
        replacement: path.resolve(__dirname, "packages/relay/src/index.ts"),
      },
      { find: "@", replacement: path.resolve(appDir, "src") },
      // The website's `~/` path alias, as in packages/website/tsconfig.json.
      { find: /^~\/(.*)$/, replacement: path.resolve(__dirname, "packages/website/src/$1") },
      { find: "@server", replacement: path.resolve(__dirname, "packages/server/src") },
      {
        find: /^react-native-keyboard-controller$/,
        replacement: path.resolve(
          resolvePackageEntry("react-native-keyboard-controller"),
          "lib/module/index.js",
        ),
      },
      {
        find: /^react-native-gesture-handler$/,
        replacement: path.resolve(
          rootNodeModules,
          "react-native-gesture-handler/lib/module/index.js",
        ),
      },
      {
        find: /^react-native\/Libraries\/Renderer\/shims\/ReactFabric$/,
        replacement: path.resolve(appDir, "test-stubs/react-native-fabric-shim.ts"),
      },
      {
        find: /^@floating-ui\/react-native$/,
        replacement: path.resolve(
          rootNodeModules,
          "@floating-ui/react-native/dist/floating-ui.react-native.esm.js",
        ),
      },
      {
        find: "react-native",
        replacement: path.resolve(appDir, "test-stubs/react-native.mjs"),
      },
      { find: "react", replacement: resolvePackageEntry("react") },
      { find: "react-dom", replacement: resolvePackageEntry("react-dom") },
      {
        find: /^@xterm\/addon-ligatures\/lib\/addon-ligatures\.mjs$/,
        replacement: path.resolve(appDir, "test-stubs/xterm-addon-ligatures.ts"),
      },
      {
        find: /^@xterm\/addon-ligatures$/,
        replacement: path.resolve(appDir, "test-stubs/xterm-addon-ligatures.ts"),
      },
      {
        find: /^react-native-unistyles$/,
        replacement: path.resolve(appDir, "test-stubs/react-native-unistyles.ts"),
      },
      {
        find: /^react-native-svg$/,
        replacement: path.resolve(appDir, "test-stubs/react-native-svg.ts"),
      },
      {
        find: /^react-native-safe-area-context$/,
        replacement: path.resolve(appDir, "test-stubs/react-native-safe-area-context.ts"),
      },
      {
        find: /^@gorhom\/bottom-sheet$/,
        replacement: path.resolve(appDir, "test-stubs/gorhom-bottom-sheet.ts"),
      },
      {
        find: /^react-native-reanimated\/scripts\/validate-worklets-version$/,
        replacement: path.resolve(appDir, "test-stubs/reanimated-validate-worklets-version.ts"),
      },
      {
        find: /^expo-clipboard$/,
        replacement: path.resolve(appDir, "test-stubs/expo-clipboard.ts"),
      },
      {
        find: /^expo-linking$/,
        replacement: path.resolve(appDir, "test-stubs/expo-linking.ts"),
      },
      {
        find: /^expo-router$/,
        replacement: path.resolve(appDir, "test-stubs/expo-router.ts"),
      },
      {
        find: /^@react-native-async-storage\/async-storage$/,
        replacement: path.resolve(appDir, "test-stubs/async-storage.ts"),
      },
      {
        find: /^lucide-react-native$/,
        replacement: path.resolve(appDir, "test-stubs/lucide-react-native.ts"),
      },
    ],
  },
  test: {
    // Fake-timer suites freeze p-throttle's clock, so a real per-second cap deadlocks them.
    env: {
      PASEO_GIT_MAX_PROCESSES_PER_SECOND: "10000",
      // The repo-root config has no setup files, so suites run here would otherwise
      // write gateway caches and codex-model-catalog.json into the real $PASEO_HOME.
      PASEO_DISABLE_GATEWAY_CACHE: "1",
      PASEO_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "paseo-root-test-home-")),
    },
    exclude: [...configDefaults.exclude, "**/.claude/**", "**/.dev/**"],
    // The website installs its own React; bundling its router lets tests render website components
    // that use router hooks against the one React the tests use. React Native packages also need
    // to run through Vite so the `react-native` web alias applies instead of Node loading Flow.
    server: {
      deps: {
        fallbackCJS: true,
        inline: [
          /packages\/website\/node_modules\/@tanstack\/(react-)?router/,
          "react-native-enriched-markdown",
          "react-native-web",
          "react-native-reanimated",
          "react-native-worklets",
          "react-native-gesture-handler",
          "react-native-keyboard-controller",
          "expo-router",
        ],
      },
    },
  },
});
