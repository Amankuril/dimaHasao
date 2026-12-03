/*
 * Incoming request popup: the main activity may show over the lock screen and turn the screen on,
 * so the full-screen intent of an incoming request can open the app on a locked phone. The native
 * module (modules/incoming-alert) switches this off again on every normal launch.
 */
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withIncomingAlert(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    const main = app?.activity?.find((a) => a.$['android:name'] === '.MainActivity');
    if (main) {
      main.$['android:showWhenLocked'] = 'true';
      main.$['android:turnScreenOn'] = 'true';
    }
    const perms = cfg.modResults.manifest['uses-permission'] || [];
    if (!perms.some((p) => p.$['android:name'] === 'android.permission.USE_FULL_SCREEN_INTENT')) {
      perms.push({ $: { 'android:name': 'android.permission.USE_FULL_SCREEN_INTENT' } });
    }
    cfg.modResults.manifest['uses-permission'] = perms;
    return cfg;
  });
};
