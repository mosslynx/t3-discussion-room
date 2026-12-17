const { withAppBuildGradle } = require("expo/config-plugins");

const LEGACY_RELEASE_SIGNING_MARKER = "// Added by withAndroidReleaseSigning";
const SIGNING_BLOCK_START = "// BEGIN withAndroidReleaseSigningConfig";
const SIGNING_BLOCK_END = "// END withAndroidReleaseSigningConfig";
const VALIDATE_BLOCK_START = "// BEGIN withAndroidReleaseSigningValidation";
const VALIDATE_BLOCK_END = "// END withAndroidReleaseSigningValidation";
const BUILD_TYPE_RELEASE_LINE = "signingConfig signingConfigs.release // withAndroidReleaseSigning";

function escapeGroovySingleQuoted(value) {
  return value.replace(/\\/g, "/").replace(/'/g, "\\'");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findBlockRange(contents, headerRegex, searchStart = 0, searchEnd = contents.length) {
  const slice = contents.slice(searchStart, searchEnd);
  const match = headerRegex.exec(slice);
  if (!match) return null;

  const openBraceIndex = searchStart + match.index + match[0].lastIndexOf("{");
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openBraceIndex; i < searchEnd; i += 1) {
    const ch = contents[i];
    const next = contents[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingleQuote) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }
    if (inDoubleQuote) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      continue;
    }

    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          start: searchStart + match.index,
          openBrace: openBraceIndex,
          closeBrace: i,
        };
      }
    }
  }

  return null;
}

function stripMarkedBlock(contents, startMarker, endMarker) {
  const pattern = new RegExp(
    `(?:^|\\r?\\n)[ \\t]*${escapeRegExp(startMarker)}[ \\t]*\\r?\\n[\\s\\S]*?[ \\t]*${escapeRegExp(endMarker)}[ \\t]*(?=\\r?\\n|$)`,
    "g",
  );
  return contents.replace(pattern, "");
}

function stripLegacySigningBlock(contents) {
  const markerIndex = contents.indexOf(LEGACY_RELEASE_SIGNING_MARKER);
  if (markerIndex === -1) return contents;
  const lineStart = contents.lastIndexOf("\n", markerIndex);
  const blockRange = findBlockRange(contents, /\brelease\s*\{/, markerIndex);
  if (!blockRange) return contents;
  const cutStart = lineStart === -1 ? 0 : lineStart;
  let cutEnd = blockRange.closeBrace + 1;
  if (contents[cutEnd] === "\r") cutEnd += 1;
  if (contents[cutEnd] === "\n") cutEnd += 1;
  return `${contents.slice(0, cutStart)}\n${contents.slice(cutEnd)}`;
}

function buildReleaseSigningConfigBlock(defaultPropertiesPath) {
  const escapedDefaultPath = defaultPropertiesPath
    ? escapeGroovySingleQuoted(defaultPropertiesPath)
    : "";
  return `        ${SIGNING_BLOCK_START}
        release {
            def signingConfigError = null
            def signingPropsPath = System.getenv("T3CODE_ANDROID_SIGNING_PROPERTIES") ?: '${escapedDefaultPath}'
            def props = new java.util.Properties()
            def propsFile = null
            def rawStoreFileFromProps = null
            try {
                propsFile = signingPropsPath ? file(signingPropsPath) : null
                if (propsFile != null && propsFile.exists()) {
                    if (!propsFile.isFile()) {
                        signingConfigError =
                            "Android release signing properties path is not a readable file: " + propsFile.absolutePath
                    } else {
                        def rawText = propsFile.getText("UTF-8")
                        if (rawText.startsWith("\\uFEFF")) {
                            rawText = rawText.substring(1)
                        }
                        def filteredLines = []
                        rawText.eachLine { line ->
                            def trimmed = line.trim()
                            if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) {
                                return
                            }
                            def storeMatch = (trimmed =~ /^storeFile\\s*[=:]\\s*(.*)$/)
                            if (storeMatch.matches()) {
                                def parsedPath = storeMatch.group(1).trim().replace('\\\\:', ':')
                                if (parsedPath ==~ /^(?:[A-Za-z]:)?(?:[^\\\\]|\\\\\\\\)+$/) {
                                    parsedPath = parsedPath.replace('\\\\\\\\', '\\\\')
                                }
                                rawStoreFileFromProps = parsedPath
                            } else {
                                filteredLines << line
                            }
                        }
                        props.load(new java.io.StringReader(filteredLines.join("\\n")))
                    }
                }
                if (signingConfigError == null) {
                    def rawStoreFile = System.getenv("T3CODE_ANDROID_KEYSTORE_PATH") ?: rawStoreFileFromProps
                    def resolvedStorePassword = System.getenv("T3CODE_ANDROID_STORE_PASSWORD") ?: props.getProperty("storePassword")
                    def resolvedKeyAlias = System.getenv("T3CODE_ANDROID_KEY_ALIAS") ?: props.getProperty("keyAlias")
                    def resolvedKeyPassword = System.getenv("T3CODE_ANDROID_KEY_PASSWORD") ?: props.getProperty("keyPassword")
                    if (!rawStoreFile || !resolvedStorePassword || !resolvedKeyAlias || !resolvedKeyPassword) {
                        signingConfigError =
                            "Missing Android release signing configuration. Set T3CODE_ANDROID_SIGNING_PROPERTIES or T3CODE_ANDROID_KEYSTORE_PATH / T3CODE_ANDROID_KEY_ALIAS / T3CODE_ANDROID_STORE_PASSWORD / T3CODE_ANDROID_KEY_PASSWORD."
                    } else {
                        def candidateStoreFile = new File(rawStoreFile)
                        def resolvedStoreFile = candidateStoreFile.isAbsolute() || propsFile == null
                            ? candidateStoreFile
                            : new File(propsFile.parentFile, rawStoreFile)
                        if (!resolvedStoreFile.isFile()) {
                            signingConfigError =
                                "Android release keystore not found at: " + resolvedStoreFile.absolutePath
                        } else {
                            storeFile resolvedStoreFile
                            storePassword resolvedStorePassword
                            keyAlias resolvedKeyAlias
                            keyPassword resolvedKeyPassword
                        }
                    }
                }
            } catch (Exception e) {
                def errorDetail = e.message ?: e.class.simpleName
                signingConfigError = "Failed to load Android release signing configuration" +
                    (propsFile != null ? " from " + propsFile.absolutePath : "") +
                    ": " + errorDetail
            }
            project.ext.t3AndroidReleaseSigningError = signingConfigError
        }
        ${SIGNING_BLOCK_END}
`;
}

function buildReleaseSigningValidationBlock() {
  return `${VALIDATE_BLOCK_START}
gradle.taskGraph.whenReady { taskGraph ->
    def releaseSigningError = project.ext.has("t3AndroidReleaseSigningError")
        ? project.ext.t3AndroidReleaseSigningError
        : null
    if (releaseSigningError != null) {
        def runningReleaseBuild = taskGraph.allTasks.any { task ->
            task.project == project &&
                task.name ==~ /(?i)(assemble|bundle|package|validateSigning|sign).*Release.*/
        }
        if (runningReleaseBuild) {
            throw new GradleException(releaseSigningError.toString())
        }
    }
}
${VALIDATE_BLOCK_END}
`;
}

function updateReleaseBuildTypeSigningConfig(contents, mode) {
  const buildTypesRange = findBlockRange(contents, /\bbuildTypes\s*\{/);
  if (!buildTypesRange) {
    if (mode === "remove") return contents;
    throw new Error(
      "withAndroidReleaseSigning: could not find buildTypes block in android/app/build.gradle.",
    );
  }

  const releaseBuildTypeRange = findBlockRange(
    contents,
    /\brelease\s*\{/,
    buildTypesRange.openBrace + 1,
    buildTypesRange.closeBrace,
  );
  if (!releaseBuildTypeRange) {
    if (mode === "remove") return contents;
    throw new Error(
      "withAndroidReleaseSigning: could not find buildTypes.release block in android/app/build.gradle.",
    );
  }

  const releaseBody = contents.slice(
    releaseBuildTypeRange.openBrace + 1,
    releaseBuildTypeRange.closeBrace,
  );
  let updatedReleaseBody = releaseBody;

  if (mode === "apply") {
    if (/\bsigningConfig\s+signingConfigs\.release\b[^\r\n]*/.test(releaseBody)) {
      updatedReleaseBody = releaseBody.replace(
        /\bsigningConfig\s+signingConfigs\.release\b[^\r\n]*/,
        BUILD_TYPE_RELEASE_LINE,
      );
    } else if (/\bsigningConfig\s+signingConfigs\.debug\b/.test(releaseBody)) {
      updatedReleaseBody = releaseBody.replace(
        /\bsigningConfig\s+signingConfigs\.debug\b/,
        BUILD_TYPE_RELEASE_LINE,
      );
    } else {
      updatedReleaseBody = `\n            ${BUILD_TYPE_RELEASE_LINE}${releaseBody}`;
    }
  } else {
    updatedReleaseBody = releaseBody.replace(
      /\bsigningConfig\s+signingConfigs\.release\s*\/\/\s*withAndroidReleaseSigning\b/,
      "signingConfig signingConfigs.debug",
    );
  }

  return (
    contents.slice(0, releaseBuildTypeRange.openBrace + 1) +
    updatedReleaseBody +
    contents.slice(releaseBuildTypeRange.closeBrace)
  );
}

function removeAndroidReleaseSigning(contents) {
  const hadPluginArtifacts =
    contents.includes(SIGNING_BLOCK_START) ||
    contents.includes(VALIDATE_BLOCK_START) ||
    contents.includes(LEGACY_RELEASE_SIGNING_MARKER) ||
    contents.includes(BUILD_TYPE_RELEASE_LINE);

  if (!hadPluginArtifacts) {
    return contents;
  }

  let next = contents;
  const hadLegacy = next.includes(LEGACY_RELEASE_SIGNING_MARKER);
  next = stripMarkedBlock(next, SIGNING_BLOCK_START, SIGNING_BLOCK_END);
  next = stripMarkedBlock(next, VALIDATE_BLOCK_START, VALIDATE_BLOCK_END);
  next = stripLegacySigningBlock(next);
  next = updateReleaseBuildTypeSigningConfig(next, "remove");
  if (hadLegacy) {
    const buildTypesRange = findBlockRange(next, /\bbuildTypes\s*\{/);
    if (buildTypesRange) {
      const releaseRange = findBlockRange(
        next,
        /\brelease\s*\{/,
        buildTypesRange.openBrace + 1,
        buildTypesRange.closeBrace,
      );
      if (releaseRange) {
        const body = next.slice(releaseRange.openBrace + 1, releaseRange.closeBrace);
        next =
          next.slice(0, releaseRange.openBrace + 1) +
          body.replace(
            /\bsigningConfig\s+signingConfigs\.release\b/,
            "signingConfig signingConfigs.debug",
          ) +
          next.slice(releaseRange.closeBrace);
      }
    }
  }
  return next.replace(/\n+$/, "\n");
}

function applyAndroidReleaseSigning(contents, options = {}) {
  const defaultPropertiesPath = options.propertiesPath?.trim() || "";
  let next = removeAndroidReleaseSigning(contents);

  const signingConfigsRange = findBlockRange(next, /\bsigningConfigs\s*\{/);
  if (!signingConfigsRange) {
    throw new Error(
      "withAndroidReleaseSigning: could not find signingConfigs block in android/app/build.gradle.",
    );
  }

  const releaseBlock = buildReleaseSigningConfigBlock(defaultPropertiesPath);
  const beforeClose = next.slice(0, signingConfigsRange.closeBrace).replace(/[ \t]*$/, "");
  const afterClose = next.slice(signingConfigsRange.closeBrace);
  const prefix = beforeClose.endsWith("\n") ? "" : "\n";
  next = `${beforeClose}${prefix}${releaseBlock}    ${afterClose.replace(/^[ \t]*/, "")}`;

  next = updateReleaseBuildTypeSigningConfig(next, "apply");

  const validationBlock = buildReleaseSigningValidationBlock();
  const trimmedEnd = next.replace(/\s*$/, "");
  return `${trimmedEnd}\n\n${validationBlock}`;
}

function isReleaseSigningConfigured(env = process.env) {
  return Boolean(
    env.T3CODE_ANDROID_SIGNING_PROPERTIES?.trim() || env.T3CODE_ANDROID_KEYSTORE_PATH?.trim(),
  );
}

function withAndroidReleaseSigning(config) {
  const propertiesPath = process.env.T3CODE_ANDROID_SIGNING_PROPERTIES?.trim() || "";

  return withAppBuildGradle(config, (nextConfig) => {
    if (nextConfig.modResults.language !== "groovy") {
      throw new Error("withAndroidReleaseSigning: android/app/build.gradle must be Groovy.");
    }
    nextConfig.modResults.contents = applyAndroidReleaseSigning(nextConfig.modResults.contents, {
      propertiesPath,
    });
    return nextConfig;
  });
}

withAndroidReleaseSigning.applyAndroidReleaseSigning = applyAndroidReleaseSigning;
withAndroidReleaseSigning.removeAndroidReleaseSigning = removeAndroidReleaseSigning;
withAndroidReleaseSigning.isReleaseSigningConfigured = isReleaseSigningConfigured;

module.exports = withAndroidReleaseSigning;
