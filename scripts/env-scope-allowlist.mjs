// Shared data for the workflow scope guards: the configuration names a job may read
// without declaring `environment:`, and the names that resolve only inside one.
//
// #369: this is the allowlist `env-scope.node-test.mjs` enforces, moved out of that
// test file verbatim. `source-ci-credential-boundary.node-test.mjs` imports it too,
// so the signing-name cross-check reads the same decision log instead of parsing
// another test's source. No test reads another test's source after this change.

// The explicit allowlist of configuration names a job without `environment:`
// may read. Every name here is configured at repository scope, so it is
// resolvable before any environment exists. This list is a deliberate
// maintenance point: adding a name is a scope decision, and removing the last
// reference to a name must also prune it here (stale entries fail).
export const REPOSITORY_SCOPED = {
  vars: [
    // Repository-scoped: App id used to mint the API-spec token and the Infra
    // handoff token; resolvable before any environment exists.
    'APP_ID',
    // Repository-scoped: the single stage switch that gates the handoff chain; resolvable before any environment exists.
    'ENABLE_BETA_MUTATION',
  ],
  secrets: [
    // Repository-scoped: App private key used only by the API-spec token step; resolvable before any environment exists.
    'APP_PRIVATE_KEY',
    // Repository-scoped: the Windows OV code-signing PFX (base64) and its export
    // password; read only by `package-windows` in `client-release.yml`.
    'WINDOWS_CERTIFICATE',
    'WINDOWS_CERTIFICATE_PASSWORD',
    // Repository-scoped: the macOS Developer ID Application `.p12` (base64), its
    // password and the App Store Connect API `.p8` (base64); read only by
    // `package-macos` in `client-release.yml`.
    'APPLE_CERTIFICATE',
    'APPLE_CERTIFICATE_PASSWORD',
    'APPLE_API_KEY_P8',
    // Repository-scoped: the Android upload keystore (base64), its password, key
    // alias and key password; read only by `client-release.yml:package-android` and
    // `client-beta-apk.yml:package-beta-apk`.
    'ANDROID_KEY_BASE64',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
  ],
};

// Configuration names that resolve only after the job enters its environment.
// The list is empty today: every name the workflows read is configured at
// repository scope. Populating it is a deliberate decision, and the referencing
// job must then declare `environment:`, or this guard fails. Adding a name here
// is not a way to make a reference pass silently.
export const ENVIRONMENT_SCOPED = [];
