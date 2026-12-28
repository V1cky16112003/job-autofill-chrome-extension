// The Chromium that Playwright installs, or the one CHROMIUM_PATH names.
export const browserOptions = process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' };
