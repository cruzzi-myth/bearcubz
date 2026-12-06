/**
 * Device setup (djay Link window): the exact commands and package name shown to the operator. Every command here was run as written in the
 * isolated install tests (tests/integration/installer-link.mjs and the package tests in the device-setup report); tests/signal-control/e1-device-setup.mjs checks the page shows them exactly. Change them only together with the package.
 */
export const LINK_PACKAGE_VERSION = '1.0.0';
export const LINK_PACKAGE = `SignalControlLink-${LINK_PACKAGE_VERSION}-macos-arm64`;
export const LINK_PACKAGE_ZIP = `${LINK_PACKAGE}.zip`;

/** The TRUSTED checksum of the package, carried by this website's own build (never taken from the download server). */
export const LINK_PACKAGE_SHA256 = '6a51acb5401f9441c12f923d4f1b866b1f14bb5d94b490c2c082ce4034ff7306';
/** Where the two Terminal steps work: a dedicated folder, so an earlier browser download can never be picked up. */
export const LINK_DOWNLOAD_DIR = '~/Downloads/SignalControlLink';
/** Shape of a signed link from the administrator-only download function; anything else is never put in a command. */
export const SIGNED_URL_SHAPE = /^https:\/\/[a-z0-9.-]+\/storage\/v1\/object\/sign\/signal-control-installers\/SignalControlLink-\d+\.\d+\.\d+-macos-arm64\.zip\?token=[A-Za-z0-9._-]+$/;

/** Step 1: download with curl (which does not mark files as downloaded) and verify the trusted SHA-256. Runs nothing it downloaded. */
export function linkDownloadCommand(signedUrl: string): string | null {
  if (!SIGNED_URL_SHAPE.test(signedUrl)) return null;
  return `mkdir -p ${LINK_DOWNLOAD_DIR} && cd ${LINK_DOWNLOAD_DIR} && curl -fsSL --proto '=https' -o ${LINK_PACKAGE_ZIP} '${signedUrl}' && echo '${LINK_PACKAGE_SHA256}  ${LINK_PACKAGE_ZIP}' | shasum -a 256 -c -`;
}
/** Step 2, only after step 1 printed "OK": unpack and run the installer (which checks every file again). */
export const LINK_INSTALL_COMMAND = `cd ${LINK_DOWNLOAD_DIR} && unzip -oq ${LINK_PACKAGE_ZIP} && bash ${LINK_PACKAGE}/install.sh`;
/** Removes the app and the helper for this user (the installer copies uninstall.sh into the helper folder). */
export const LINK_UNINSTALL_COMMAND = 'bash "$HOME/Library/Application Support/Signal Control Link/uninstall.sh"';
/** Starts the helper without the browser: the same as opening the app from Spotlight. */
export const LINK_OPEN_APP_COMMAND = 'open -a "Signal Control Link"';
/** Shows whether Node.js is installed and its version. */
export const NODE_CHECK_COMMAND = 'node -v';

export const NODE_DOWNLOAD_URL = 'https://nodejs.org/';
export const NODE_BREW_COMMAND = 'brew install node';
export const BLACKHOLE_URL = 'https://existential.audio/blackhole/';
export const BLACKHOLE_BREW_COMMAND = 'brew install blackhole-2ch';
export const HOMEBREW_URL = 'https://brew.sh/';

/** Supported, verified configuration. Nothing else is advertised until it has been tested. */
export const SUPPORTED_PLATFORM = 'Mac with Apple Silicon, Google Chrome, Node.js. Verified: macOS 26.6 on Apple M4 with Node.js 26. Intel Macs and Windows are not supported.';
