import * as NodeModule from "node:module";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, production, or discussion.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  vi.stubEnv("T3CODE_ANDROID_SIGNING_PROPERTIES", "C:\\signing\\signing.properties");
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
  expect(config.plugins).not.toContain("./plugins/withAndroidReleaseSigning.cjs");
});

it.each([
  ["development", "com.t3tools.t3code.dev", "t3code-dev", "T3 Code Dev"],
  ["preview", "com.t3tools.t3code.preview", "t3code-preview", "T3 Code Preview"],
])(
  "keeps existing identifiers and scheme for APP_VARIANT=%j",
  async (value, identifier, scheme, name) => {
    vi.stubEnv("T3CODE_ANDROID_SIGNING_PROPERTIES", "C:\\signing\\signing.properties");
    const config = await loadConfig(value);
    expect(config.name).toBe(name);
    expect(config.scheme).toBe(scheme);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.updates?.enabled).toBe(true);
    expect(config.android?.intentFilters).toHaveLength(1);
    expect(config.plugins).not.toContain("./plugins/withAndroidReleaseSigning.cjs");
  },
);

it("configures the standalone co-installable discussion variant without OTA updates or hosted intent filters", async () => {
  const config = await loadConfig("discussion");
  expect(config.name).toBe("T3 讨论版");
  expect(config.scheme).toBe("t3code-discussion");
  expect(config.android?.package).toBe("com.t3tools.t3code.discussion");
  expect(config.ios?.bundleIdentifier).toBe("com.t3tools.t3code.discussion");
  expect(config.updates?.enabled).toBe(false);
  expect(config.android?.intentFilters).toBeUndefined();
  expect(config.android?.adaptiveIcon?.backgroundColor).toBe("#0F766E");
  expect(config.plugins).toContain("./plugins/withAndroidReleaseSigning.cjs");
});

describe("withAndroidReleaseSigning", () => {
  type AppBuildGradleMod = (config: {
    readonly name: string;
    readonly slug: string;
    readonly modResults: { readonly language: string; contents: string };
  }) => Promise<{ readonly modResults: { readonly language: string; readonly contents: string } }>;

  const requireFromHere = NodeModule.createRequire(import.meta.url);
  const plugin = requireFromHere("./plugins/withAndroidReleaseSigning.cjs") as ((config: {
    readonly name: string;
    readonly slug: string;
  }) => {
    readonly mods?: {
      readonly android?: {
        readonly appBuildGradle?: AppBuildGradleMod;
      };
    };
  }) & {
    readonly applyAndroidReleaseSigning: (
      contents: string,
      options?: { readonly propertiesPath?: string },
    ) => string;
    readonly removeAndroidReleaseSigning: (contents: string) => string;
  };

  const sampleGradle = [
    "android {",
    "    signingConfigs {",
    "        debug {",
    "            storeFile file('debug.keystore')",
    "            storePassword 'android'",
    "            keyAlias 'androiddebugkey'",
    "            keyPassword 'android'",
    "        }",
    "    }",
    "    buildTypes {",
    "        debug {",
    "            signingConfig signingConfigs.debug",
    "        }",
    "        release {",
    "            signingConfig signingConfigs.debug",
    "            minifyEnabled false",
    "        }",
    "    }",
    "}",
    "",
  ].join("\n");

  async function runPluginMod(contents: string) {
    const modded = plugin({ name: "T3 讨论版", slug: "t3-code" });
    const handler = modded.mods?.android?.appBuildGradle;
    expect(handler).toBeTypeOf("function");
    const result = await handler!({
      name: "T3 讨论版",
      slug: "t3-code",
      modResults: { language: "groovy", contents },
    });
    return result.modResults.contents;
  }

  it("applies, updates, and removes release signing idempotently without embedding secrets or failing debug tasks", () => {
    const appliedA = plugin.applyAndroidReleaseSigning(sampleGradle, {
      propertiesPath: "C:\\signing\\first\\signing.properties",
    });
    expect(appliedA).toBe(
      plugin.applyAndroidReleaseSigning(appliedA, {
        propertiesPath: "C:\\signing\\first\\signing.properties",
      }),
    );
    const signingBlock = appliedA.slice(
      appliedA.indexOf("// BEGIN withAndroidReleaseSigningConfig"),
      appliedA.indexOf("// END withAndroidReleaseSigningConfig"),
    );
    expect(signingBlock).toContain("C:/signing/first/signing.properties");
    expect(signingBlock).toContain("rawStoreFileFromProps");
    expect(signingBlock).toContain("if (!propsFile.isFile())");
    expect(signingBlock).toContain("if (!resolvedStoreFile.isFile())");
    expect(signingBlock).toContain("try {");
    expect(signingBlock).toContain("catch (Exception e)");
    expect(signingBlock).toContain("project.ext.t3AndroidReleaseSigningError = signingConfigError");
    expect(signingBlock).not.toMatch(/storePassword\s+['"]/);
    expect(signingBlock).not.toMatch(/keyPassword\s+['"]/);
    expect(signingBlock).not.toMatch(/throw new GradleException/);
    expect(appliedA).toContain("signingConfig signingConfigs.release // withAndroidReleaseSigning");
    expect(appliedA).toContain("debug {\n            signingConfig signingConfigs.debug");
    expect(appliedA).toContain("gradle.taskGraph.whenReady");

    const appliedB = plugin.applyAndroidReleaseSigning(appliedA, {
      propertiesPath: "D:\\signing\\second\\signing.properties",
    });
    expect(appliedB).not.toContain("C:/signing/first/signing.properties");
    expect(appliedB).toContain("D:/signing/second/signing.properties");
    expect(appliedB.match(/\/\/ BEGIN withAndroidReleaseSigningConfig\b/g)).toHaveLength(1);
    expect(appliedB.match(/\/\/ BEGIN withAndroidReleaseSigningValidation\b/g)).toHaveLength(1);

    const removed = plugin.removeAndroidReleaseSigning(appliedB);
    expect(removed).not.toContain("withAndroidReleaseSigning");
    expect(removed).not.toContain("D:/signing/second/signing.properties");
    expect(removed).not.toContain("signingConfigs.release");
    expect(removed).toContain("release {\n            signingConfig signingConfigs.debug");
    expect(plugin.removeAndroidReleaseSigning(sampleGradle)).toBe(sampleGradle);
  });

  it("keeps release signing config and deferred validation when discussion prebuild runs without signing env vars", async () => {
    vi.stubEnv("T3CODE_ANDROID_SIGNING_PROPERTIES", "");
    vi.stubEnv("T3CODE_ANDROID_KEYSTORE_PATH", "");

    const freshOut = await runPluginMod(sampleGradle);
    expect(freshOut).toContain(`System.getenv("T3CODE_ANDROID_SIGNING_PROPERTIES") ?: ''`);
    expect(freshOut).toContain(`System.getenv("T3CODE_ANDROID_KEYSTORE_PATH")`);
    expect(freshOut).toContain(`System.getenv("T3CODE_ANDROID_STORE_PASSWORD")`);
    expect(freshOut).toContain(`System.getenv("T3CODE_ANDROID_KEY_ALIAS")`);
    expect(freshOut).toContain(`System.getenv("T3CODE_ANDROID_KEY_PASSWORD")`);
    expect(freshOut).toContain("signingConfig signingConfigs.release // withAndroidReleaseSigning");
    expect(freshOut).toContain("gradle.taskGraph.whenReady");
    expect(freshOut).not.toContain("release {\n            signingConfig signingConfigs.debug");

    // Re-prebuilding an already configured file with env vars unset clears the stale path while keeping release guard.
    vi.stubEnv("T3CODE_ANDROID_SIGNING_PROPERTIES", "C:\\signing\\stale\\signing.properties");
    const withStalePath = await runPluginMod(sampleGradle);
    expect(withStalePath).toContain("C:/signing/stale/signing.properties");

    vi.stubEnv("T3CODE_ANDROID_SIGNING_PROPERTIES", "");
    const clearedPathOut = await runPluginMod(withStalePath);
    expect(clearedPathOut).not.toContain("C:/signing/stale/signing.properties");
    expect(clearedPathOut).toContain(`System.getenv("T3CODE_ANDROID_SIGNING_PROPERTIES") ?: ''`);
    expect(clearedPathOut).toContain(
      "signingConfig signingConfigs.release // withAndroidReleaseSigning",
    );
    expect(clearedPathOut).toContain("gradle.taskGraph.whenReady");
    expect(clearedPathOut).toBe(freshOut);
  });
});
