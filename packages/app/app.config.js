const fs = require("node:fs");
const path = require("node:path");
const pkg = require("./package.json");
const withAndroidAsyncStorageSize = require("./plugins/with-android-async-storage-size");
const withAndroidDisableViewPreallocation = require("./plugins/with-android-disable-view-preallocation");
const withAndroidIgnoreBoldText = require("./plugins/with-android-ignore-bold-text");
const withAndroidOptionalCamera = require("./plugins/with-android-optional-camera");
const withAndroidProfileable = require("./plugins/with-android-profileable");
const withAndroidSplashWindowBackground = require("./plugins/with-android-splash-window-background");
const withAndroidTransparentNavigationBar = require("./plugins/with-android-transparent-navigation-bar");
const withFdroidAutolinking = require("./plugins/with-fdroid-autolinking");
const withPasteInput = require("./plugins/with-paste-input");
const withAndroidScroll = require("./modules/paseo-scroll/app.plugin");
const withAndroidDisplayMetrics = require("./modules/paseo-display-metrics/app.plugin");
const withAndroidSavedState = require("./modules/paseo-saved-state/app.plugin");
const { getAppConfigVersion } = require("./native-release-version");

function readTrimmedEnv(key) {
  const value = process.env[key];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveSecretFile(params) {
  const fromEnv = readTrimmedEnv(params.envKey);
  if (fromEnv) {
    return fromEnv;
  }

  const fallbackAbsolutePath = path.resolve(__dirname, params.fallbackRelativePath);
  if (fs.existsSync(fallbackAbsolutePath)) {
    return params.fallbackRelativePath;
  }

  return undefined;
}

function resolveBuildProfile(isFdroidBuild) {
  if (isFdroidBuild) {
    return {
      androidPermissions: [
        "RECORD_AUDIO",
        "android.permission.RECORD_AUDIO",
        "android.permission.MODIFY_AUDIO_SETTINGS",
      ],
      cameraPlugins: [],
      fdroidPlugins: [withFdroidAutolinking],
      notificationPlugins: [],
    };
  }

  return {
    androidPermissions: [
      "RECORD_AUDIO",
      "android.permission.RECORD_AUDIO",
      "android.permission.MODIFY_AUDIO_SETTINGS",
      "CAMERA",
      "android.permission.CAMERA",
    ],
    cameraPlugins: [
      [
        "expo-camera",
        {
          cameraPermission: "Allow $(PRODUCT_NAME) to access your camera to scan pairing QR codes.",
        },
      ],
    ],
    fdroidPlugins: [],
    notificationPlugins: [
      [
        "expo-notifications",
        {
          icon: "./assets/images/notification-icon.png",
          color: "#20744A",
        },
      ],
    ],
  };
}

function resolveVariant(appVariant, isAndroidNightly) {
  if (isAndroidNightly) {
    return {
      name: "Paseo Nightly",
      packageId: "sh.paseo.nightly",
      googleServicesFile: resolveSecretFile({
        envKey: "GOOGLE_SERVICES_FILE_NIGHTLY",
        fallbackRelativePath: "./.secrets/google-services.nightly.json",
      }),
      googleServiceInfoPlist: undefined,
    };
  }

  const variants = {
    production: {
      name: "Paseo",
      packageId: "sh.paseo",
      googleServicesFile: resolveSecretFile({
        envKey: "GOOGLE_SERVICES_FILE_PROD",
        fallbackRelativePath: "./.secrets/google-services.prod.json",
      }),
      googleServiceInfoPlist: resolveSecretFile({
        envKey: "GOOGLE_SERVICE_INFO_PLIST_PROD",
        fallbackRelativePath: "./.secrets/GoogleService-Info.prod.plist",
      }),
    },
    development: {
      name: "Paseo Debug",
      packageId: "sh.paseo.debug",
      googleServicesFile: resolveSecretFile({
        envKey: "GOOGLE_SERVICES_FILE_DEBUG",
        fallbackRelativePath: "./.secrets/google-services.debug.json",
      }),
      googleServiceInfoPlist: resolveSecretFile({
        envKey: "GOOGLE_SERVICE_INFO_PLIST_DEBUG",
        fallbackRelativePath: "./.secrets/GoogleService-Info.debug.plist",
      }),
    },
  };

  return variants[appVariant] ?? variants.production;
}

function resolveForkIdentity(isFdroidBuild) {
  const forkIdSuffix = process.env.PASEO_FORK_ID_SUFFIX?.trim();
  const explicitAndroidPackageId = process.env.PASEO_ANDROID_PACKAGE_ID?.trim();
  const explicitAndroidAppName = process.env.PASEO_ANDROID_APP_NAME?.trim();
  const explicitUrlScheme = process.env.PASEO_URL_SCHEME?.trim();
  const explicitExpoUpdatesUrl = process.env.PASEO_EXPO_UPDATES_URL?.trim();
  const explicitExpoProjectId = process.env.PASEO_EXPO_PROJECT_ID?.trim();
  const explicitExpoOwner = process.env.PASEO_EXPO_OWNER?.trim();
  const androidVersionCode = Number.parseInt(process.env.PASEO_ANDROID_VERSION_CODE ?? "", 10);
  const isForkBuild = Boolean(
    forkIdSuffix ||
    explicitAndroidPackageId ||
    explicitAndroidAppName ||
    explicitUrlScheme ||
    explicitExpoUpdatesUrl ||
    explicitExpoProjectId ||
    explicitExpoOwner,
  );

  function getNativeBuildVersionCode(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
    if (!match) {
      throw new Error(`Cannot derive Android versionCode from non-semver version: ${version}`);
    }

    const [, majorText, minorText, patchText] = match;
    const major = Number(majorText);
    const minor = Number(minorText);
    const patch = Number(patchText);

    if (minor > 999 || patch > 999) {
      throw new Error(`Cannot derive collision-free Android versionCode from version: ${version}`);
    }

    const versionCode = major * 1_000_000 + minor * 1_000 + patch;

    if (!Number.isSafeInteger(versionCode) || versionCode <= 0 || versionCode > 2_100_000_000) {
      throw new Error(`Derived Android versionCode is out of range: ${versionCode}`);
    }

    return versionCode;
  }

  function optionalEnv(value) {
    return value && value.length > 0 ? value : undefined;
  }

  function resolveAppName(defaultName) {
    return optionalEnv(explicitAndroidAppName) ?? defaultName;
  }

  function resolvePackageId(defaultPackageId) {
    if (explicitAndroidPackageId) {
      return explicitAndroidPackageId;
    }

    if (forkIdSuffix) {
      return `${defaultPackageId}.${forkIdSuffix}`;
    }

    return defaultPackageId;
  }

  function resolveUpdatesConfig() {
    if (isFdroidBuild) {
      return { enabled: false };
    }

    if (explicitExpoUpdatesUrl) {
      return { url: explicitExpoUpdatesUrl };
    }

    if (isForkBuild) {
      return { enabled: false };
    }

    return { url: "https://u.expo.dev/0e7f65ce-0367-46c8-a238-2b65963d235a" };
  }

  function resolveExpoProjectId() {
    if (explicitExpoProjectId) {
      return explicitExpoProjectId;
    }

    return isForkBuild ? undefined : "0e7f65ce-0367-46c8-a238-2b65963d235a";
  }

  function resolveExpoOwner() {
    if (explicitExpoOwner) {
      return explicitExpoOwner;
    }

    return isForkBuild ? undefined : "getpaseo";
  }

  return {
    resolveAppName,
    resolvePackageId,
    resolveUpdatesConfig,
    resolveExpoProjectId,
    resolveExpoOwner,
    explicitUrlScheme,
    isForkBuild,
    getNativeBuildVersionCode,
    androidVersionCode,
  };
}

function resolveBuildVersion(config, isIosNightly, isAndroidNightly, identity) {
  const { isForkBuild, getNativeBuildVersionCode, androidVersionCode } = identity;
  const isMobileNightly = isIosNightly || isAndroidNightly;
  const nightlyVersionInput = isMobileNightly
    ? (readTrimmedEnv("PASEO_NIGHTLY_VERSION") ?? config?.version ?? pkg.version)
    : (config?.version ?? pkg.version);
  const nightlyCommit = readTrimmedEnv("PASEO_NIGHTLY_COMMIT");

  const forkCode = isForkBuild && !isMobileNightly ? getNativeBuildVersionCode(pkg.version) : null;
  const appConfigVersion = forkCode
    ? {
        version: pkg.version,
        native: { iosBuildNumber: String(forkCode), androidVersionCode: forkCode },
      }
    : getAppConfigVersion(nightlyVersionInput, {
        iosNightly: isIosNightly,
        androidNightly: isAndroidNightly,
      });

  const versionCode =
    androidVersionCode > 0 ? androidVersionCode : appConfigVersion.native?.androidVersionCode;
  return { appConfigVersion, nightlyCommit, versionCode };
}

module.exports = ({ config } = {}) => {
  const appVariant = process.env.APP_VARIANT ?? "production";
  const isFdroidBuild = process.env.PASEO_FDROID_BUILD === "1";
  const isWatchdogBuild = process.env.PASEO_WATCHDOG_BUILD === "1";
  const isProfileBuild = process.env.PASEO_PROFILE_BUILD === "1";
  const isIosNightly = process.env.PASEO_IOS_NIGHTLY === "1";
  const isAndroidNightly = process.env.PASEO_ANDROID_NIGHTLY === "1";

  const identity = resolveForkIdentity(isFdroidBuild);
  const {
    resolveAppName,
    resolvePackageId,
    resolveUpdatesConfig,
    resolveExpoProjectId,
    resolveExpoOwner,
    explicitUrlScheme,
  } = identity;
  const { appConfigVersion, nightlyCommit, versionCode } = resolveBuildVersion(
    config,
    isIosNightly,
    isAndroidNightly,
    identity,
  );
  const buildProfile = resolveBuildProfile(isFdroidBuild);
  const variant = resolveVariant(appVariant, isAndroidNightly);
  const expoProjectId = resolveExpoProjectId();
  const expoOwner = resolveExpoOwner();
  return {
    name: resolveAppName(variant.name),
    slug: "voice-mobile",
    version: appConfigVersion.version,
    orientation: "default",
    icon: "./assets/images/icon.png",
    scheme: explicitUrlScheme || "paseo",
    runtimeVersion: { policy: "appVersion" },
    updates: resolveUpdatesConfig(),
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    ios: {
      icon: "./assets/images/Paseo.icon",
      supportsTablet: true,
      infoPlist: {
        NSMicrophoneUsageDescription: "This app needs access to the microphone for voice commands.",
        ITSAppUsesNonExemptEncryption: false,
      },
      bundleIdentifier: resolvePackageId(variant.packageId),
      ...(variant.googleServiceInfoPlist
        ? { googleServicesFile: variant.googleServiceInfoPlist }
        : {}),
      ...(appConfigVersion.native?.iosBuildNumber
        ? { buildNumber: appConfigVersion.native.iosBuildNumber }
        : {}),
    },
    android: {
      adaptiveIcon: {
        backgroundColor: "#000000",
        foregroundImage: "./assets/images/android-icon-foreground.png",
        monochromeImage: "./assets/images/android-icon-monochrome.png",
      },
      edgeToEdgeEnabled: true,
      predictiveBackGestureEnabled: false,
      softwareKeyboardLayoutMode: "resize",
      // Allow HTTP connections for local network hosts (required for release builds)
      usesCleartextTraffic: true,
      permissions: buildProfile.androidPermissions,
      package: resolvePackageId(variant.packageId),
      ...(versionCode != null ? { versionCode } : {}),
      ...(variant.googleServicesFile ? { googleServicesFile: variant.googleServicesFile } : {}),
    },
    web: {
      output: "single",
      favicon: "./assets/images/favicon.png",
    },
    autolinking: {
      searchPaths: ["../../node_modules", "./node_modules"],
    },
    plugins: [
      "./modules/paseo-hardware-keyboard/app.plugin",
      "expo-router",
      "expo-local-authentication",
      "@config-plugins/react-native-pdf",
      withPasteInput,
      withAndroidScroll,
      withAndroidDisplayMetrics,
      withAndroidSavedState,
      withAndroidDisableViewPreallocation,
      withAndroidIgnoreBoldText,
      [withAndroidAsyncStorageSize, 64],
      ...buildProfile.cameraPlugins,
      withAndroidOptionalCamera,
      [
        "expo-splash-screen",
        {
          image: "./assets/images/splash-icon.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: "#ffffff",
          dark: {
            backgroundColor: "#000000",
          },
        },
      ],
      withAndroidSplashWindowBackground,
      withAndroidTransparentNavigationBar,
      ...buildProfile.notificationPlugins,
      "expo-audio",
      [
        "expo-gradle-jvmargs",
        {
          xmx: "4096m",
          maxMetaspace: "1024m",
        },
      ],
      [
        "expo-build-properties",
        {
          ios: { enableSceneSupport: true },
          android: {
            minSdkVersion: 29,
            kotlinVersion: "2.1.20",
            enableMinifyInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
            // Allow HTTP connections for local network hosts in release builds
            usesCleartextTraffic: true,
          },
        },
      ],
      ...buildProfile.fdroidPlugins,
      ...(isProfileBuild || isWatchdogBuild ? [withAndroidProfileable] : []),
    ],
    experiments: {
      typedRoutes: true,
      reactCompiler: true,
      autolinkingModuleResolution: true,
    },
    extra: {
      fdroidBuild: isFdroidBuild,
      profileBuild: isProfileBuild,
      watchdogBuild: isWatchdogBuild,
      ...(appConfigVersion.nightlyVersion
        ? { nightlyVersion: appConfigVersion.nightlyVersion }
        : {}),
      ...(nightlyCommit ? { nightlyCommit } : {}),
      diagnosticRevision: process.env.PASEO_DIAGNOSTIC_REVISION,
      diagnosticBuildTime: process.env.PASEO_DIAGNOSTIC_BUILD_TIME,
      router: {},
      ...(expoProjectId ? { eas: { projectId: expoProjectId } } : {}),
    },
    ...(expoOwner ? { owner: expoOwner } : {}),
  };
};
