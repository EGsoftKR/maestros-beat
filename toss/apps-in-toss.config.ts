import { defineConfig } from '@apps-in-toss/web-framework/config';

// appName must equal the app id registered in the Apps in Toss console.
export default defineConfig({
  appName: process.env.AIT_APP_NAME || 'maestros-beats',
  permissions: [],
  navigationBar: {
    withBackButton: false,
    withHomeButton: false,
    withTitle: false,
    transparentBackground: true,
    theme: 'dark',
  },
  webView: {
    allowsInlineMediaPlayback: true,
    mediaPlaybackRequiresUserAction: false,
    bounces: false,
    pullToRefreshEnabled: false,
    overScrollMode: 'never',
    allowsBackForwardNavigationGestures: false,
  },
  webBundleDir: 'dist',
});
