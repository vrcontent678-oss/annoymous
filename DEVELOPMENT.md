# Annoymous: details and development

## What it does

| Feature | How |
| --- | --- |
| Anonymity switch | Off by default: plain, fast Chromium with your real IP. On (Ctrl+Shift+A), the profile goes through bundled Tor or your own proxy. "New IP" (Ctrl+Shift+U) gets another address, and you can pick a country. |
| Extensions | Installed per profile from the Chrome Web Store (signature checked) or from a folder. They use the profile's own route and cannot start programs. |
| Kill switch | Sessions start on a route that goes nowhere and only open after a route check. If Tor stops, traffic stops. |
| Profiles | A separate Chromium session each: cookies, logins, storage, cache. "Forget everything on close" profiles stay in memory. |
| Cookies | See which sites saved cookies in a profile and delete one cookie or everything from a site. Cookie contents are not shown there. |
| Moving cookies | Move or copy one site or all cookies to another profile, or bring them in from another browser with an exported cookies.txt or JSON file. |
| Split view | Two tabs side by side (Ctrl+Shift+E). Drag the divider to resize. |
| Developer tools | Own interface (Ctrl+Shift+I or F12): elements and styles, console, network, storage. It uses Chromium's inspection commands, from a fixed list. |
| IP map | Shows the country websites see and lets you pick one. The map and the location database are inside the app, so no map service learns your address. |
| Ad blocker | On or off per profile and per site. EasyList, EasyPrivacy and uBlock filters through Ghostery's engine, plus third-party cookie blocking. |
| Blob game | Click the blob on a new tab or an offline page (or press Space). Jump over cookies, duck under eyes. The best score is saved per profile, but not in profiles that forget everything. |
| Anti-tracking | HTTPS first, tracking tags removed from links, UTC clock, generic language and hardware, noisy canvas and audio, WebRTC limited to the proxy. |
| Lockdown | Sandboxed pages, no permissions by default, no access to the local network, encrypted settings and cookies, data folder readable by your account only, tamper-checked app code and Tor. |

## Limits

- **Anonymity is off until you turn it on.** The orange dot and the raised mask mean websites see your real IP.
- **Not every extension works.** Electron lacks some Chrome features. Extensions that block requests, use the side panel or talk to other programs do not work fully, and the install prompt says so.
- Extensions you allow on all websites can read those pages, also while you are anonymous.
- **Signing in identifies you.** A site you log in to knows who you are, whatever your IP.
- **Tor Browser is still the better choice if your safety depends on anonymity.** Its users all look alike. This browser's fingerprint protection runs in the page, so a determined site can detect it, and workers are only partly covered.
- **Malware running under your Windows account** can read what you can read, including this browser's data.
- **It does not update itself.** Chromium gets security fixes every few weeks. Close the browser and run `npm run update` in this folder at least monthly.
- The exe is not code-signed, so Windows SmartScreen may warn on another PC.
- Some sites block Tor or ask for CAPTCHAs, and Google may refuse sign-in from browsers it does not know.

- Copying cookies to another profile lets websites link the two profiles. Some sites refuse moved logins, because only cookies move.
- An exported cookie file works like your passwords. Delete it after importing, and be careful with export extensions, because fake ones steal logins.
- The developer tools have no breakpoint debugger, and do not show the structure of frames from other sites.

## Credits

Country data: IPFire Location Database, CC BY-SA 4.0. Map: Natural Earth, public domain. Anonymity: the Tor program by the Tor Project. Filters: EasyList, EasyPrivacy and uBlock Origin lists, through Ghostery's adblocker.

## Development

You need Windows and Node.js. Run `npm install` and `node node_modules/electron/install.js` once, then:

`npm start` runs from source, `npm test` attacks it from inside a page, `npm run build` creates `app`. `npm run installer` then packs `app` into `Annoymous-Setup.exe`.
Data: `UserData` (app) and `.dev-data` (source and tests).

| File | Role |
| --- | --- |
| `src/main.js` | Startup, flags, IPC checks |
| `src/profile-session.js` | All network and permission rules for a profile |
| `src/relay.js`, `src/tor.js`, `src/dns.js` | Tor isolation, Tor process, name lookups |
| `src/extensions.js`, `src/crx.js` | Extensions, and checking and unpacking their packages |
| `src/dialogs.js` | The browser's own pop-ups, also for `alert()` and `confirm()` on pages |
| `src/cookies.js`, `src/geo.js` | Cookie list, deletion, moving and import; offline country lookup |
| `src/devtools.js`, `src/ui/devtools.*` | Developer tools: allowed commands, and their interface |
| `src/shields.js`, `src/tab-preload.js` | Ad blocking and page hardening |
| `src/ui/game.js` | The blob game |
| `src/browser.js`, `src/ui` | Tabs, commands and interface |

## License

The source code is under the [Mozilla Public License 2.0](LICENSE). You may use, change and share it, and changes to these files must stay open too. The Tor program, the filter lists and the location database keep their own licenses.
