/**
 * ── WXT Configuration File ──────────────────────────────────────────────────
 * Central build and packing configuration for the browser extension.
 * WXT dynamically reads package version, eliminating hardcoded desync risks.
 */

import fs from 'fs';
import path from 'path';
import { defineConfig } from 'wxt';

// Safely load the .env file before WXT processes the configuration
try {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf-8');
    for (const line of envContent.split(/\r?\n/)) {
      const trimmedLine = line.trim();
      if (!trimmedLine || trimmedLine.startsWith('#') || !trimmedLine.includes('=')) {
        continue;
      }
      const [key, ...valueParts] = trimmedLine.split('=');
      const value = valueParts.join('=').trim();
      if (key) {
        process.env[key.trim()] = value.replace(/^["']|["']$/g, '');
      }
    }
  }
} catch (error) {
  // Fall back silently if the .env file is missing or unreadable
}

const currentBrowser = process.env.WXT_BROWSER || 'chrome';

const icons = {
  "16": "icon/16.png",
  "32": "icon/32.png",
  "48": "icon/48.png",
  "96": "icon/96.png",
  "128": "icon/128.png"
};

// Where the toolbar button starts out in Firefox, which otherwise puts it in the
// extensions menu. Chrome ignores `default_area`.
const toolbarButton = { default_icon: icons, default_area: 'navbar' as const };

// Persistent dev profiles, one per browser family. Both are always configured:
// the browser actually launched can come from the CLI (`wxt -b chrome`) rather
// than from WXT_BROWSER, and a profile that is only set up for the env value
// leaves the other browser on a throwaway profile that forgets pinned icons,
// installed extensions and settings on every run.
const firefoxProfilePath = path.resolve(process.cwd(), '.wxt/firefox-profile');
const chromiumProfilePath = path.resolve(process.cwd(), '.wxt/chromium-profile');

for (const profilePath of [firefoxProfilePath, chromiumProfilePath]) {
  try {
    fs.mkdirSync(profilePath, { recursive: true });
  } catch (error) {
    console.warn(`[wxt.config] Could not create the dev profile at ${profilePath}; the browser will start with a temporary one.`, error);
  }
}

export default defineConfig({
  srcDir: 'src',
  browser: currentBrowser,
  modules: ['@wxt-dev/module-svelte'],

  svelte: {
    vite: {
      compilerOptions: {
        hmr: false,
      },
    },
  },

  webExt: {
    keepProfileChanges: true,
    firefoxProfile: firefoxProfilePath,
    chromiumProfile: chromiumProfilePath,
    startUrls: [
      'https://www.youtube.com/watch?v=jNVxpEiJIR4',
      'https://www.youtube.com/watch?v=JPcsLaGA7fI&list=PLI76y3FWv18CrvaxtcS5QcAb7qaUQHtmB',
      'https://reader.ttsu.app',
      'https://app.yatsu.moe',
      'https://www.yomiuri.co.jp/editorial/20260506-GYT1T00155/',
    ],
  },

  manifest: {
    name: 'NihongoAutoTracker',
    description: 'An unofficial NihongoTracker extension to automate your Japanese immersion logging.',
    version: '4.7.0', // DO NOT CHANGE THIS MANUALLY, USE pnpm release TO RELEASE, AND IT WILL CHANGE AUTOMATICALLY
    permissions: [
      'storage',
      'contextMenus',
      'notifications',
      'tabs',
      'alarms',
    ],
    host_permissions: [
      'https://nihongotracker.app/*',
      'https://*.nihongotracker.app/*',
      'https://api.trakt.tv/*',
    ],
    // The page-world copy of the ttu reader position. Chrome only lets a page load
    // it on the hosts listed here; Firefox builds inline it instead.
    web_accessible_resources: [
      { resources: ['ttu-live-bridge.js'], matches: ['https://reader.ttsu.app/*', 'https://app.yatsu.moe/*'] },
    ],
    icons,
    // Firefox is built as MV2, where the button is `browser_action`. WXT keeps
    // whichever of the two keys the target uses.
    action: toolbarButton,
    browser_action: toolbarButton,
    browser_specific_settings: {
      gecko: {
        id: 'nihongo-auto-tracker@nta.com',
        // 140 is the first Firefox that shows the data consent declared below. An
        // older one would install the add-on and send data without asking.
        strict_min_version: '140.0',
        // Sent out of the browser: the API key (and Trakt sign-in), the addresses and
        // titles of what is logged, character counts and times read off pages, and
        // what is searched to match them. PRIVACY.md has the full list.
        data_collection_permissions: {
          required: ['authenticationInfo', 'browsingActivity', 'websiteContent', 'searchTerms'],
        },
      },
    },
  },
});
