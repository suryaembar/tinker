import { syncAll } from './lib/installer.js';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// Chrome clears user scripts when an extension updates, so rebuild them from storage.
const sync = () => syncAll().catch((e) => console.warn('[Tinker] sync:', e.message));
chrome.runtime.onInstalled.addListener(sync);
chrome.runtime.onStartup.addListener(sync);
