<p align="center">
  <img src="./assets/icon.svg" width="64" height="64" alt="Usage Tracker icon" />
</p>

<h1 align="center">Usage Tracker for BB</h1>

<p align="center">
  Codex and Claude Code limits, always visible in BB's sidebar footer.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/bb-plugin-usage-tracker"><img src="https://img.shields.io/npm/v/bb-plugin-usage-tracker?style=flat-square" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/BB-%E2%89%A5%200.38-7c3aed?style=flat-square" alt="BB 0.38 or newer" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-16a34a?style=flat-square" alt="MIT license" /></a>
</p>

Usage Tracker adds one compact, live strip beside BB's existing sidebar
utility icons. Claude Code and Codex each show a progress bar and their current
usage reading, without adding a navigation item or a separate plugin page.

![Usage Tracker expanded in BB's sidebar](./assets/usage-tracker-sidebar.png)

## Features

- Shows Codex and Claude Code subscription usage in BB's sidebar footer.
- Marks usage bars amber from 80% and red from 95%, matching the earlier Usage Limit indicator.
- Lets you show or hide Codex and Claude Code independently; the strip
  compacts for one provider and disappears when both are disabled.
- Expands either provider to show its five-hour and weekly percentages.
- Includes reset timing and provider session status in the expanded view.
- Refreshes automatically every five minutes and whenever a stale BB window
  becomes active again.
- Provides a manual refresh button for both providers.
- Preserves last-known limit windows through temporary errors, expired
  sessions, and rate limits.
- Cleans up its UI on plugin reload, disable, or removal and works alongside a
  custom thread list such as t3sidebar.

## Install

Usage Tracker requires BB 0.38 or newer. Install the public npm package:

```sh
bb plugin install npm:bb-plugin-usage-tracker
```

The strip appears in the bottom of the sidebar as soon as the plugin loads.
Both providers are enabled by default. Change them independently under
**Settings → Plugins → Usage Tracker**.

The provider CLIs must be installed and signed in for BB to report their usage:

```sh
codex login
claude
```

If a CLI is missing, signed out, or expired, expand that provider in the strip
to see the recovery instruction reported by BB.

### Codex OAuth through CLIProxyAPI

When Codex authentication lives in CLIProxyAPI rather than the local CLI,
set **Codex OAuth proxy URL** to the server root URL. The proxy must support
the v8 management API (`/v8/management/credentials` and
`/v8/management/requests/api-call`). Set **Proxy management key** to its
management key, or **Proxy credentials file** to an absolute path on the BB
server to a JSON file containing `managementKey`. The management key is
different from the inference client API key and is never sent to the browser.

For a local proxy using an existing credentials file:

```sh
bb plugin config usage-tracker set proxyCredentialsFile /absolute/path/to/secrets.json
bb plugin config usage-tracker set codexProxyUrl http://127.0.0.1:18318
```

Claude Code and Codex use the same compact footer: provider icon, progress bar,
and usage percentage. Plan names, account-count badges and disclosure arrows
are not displayed. Open Codex to select the account whose usage is shown; the
list identifies accounts by email and shows their quota windows and reset times.
The selected email is also available in the footer tooltip.

The browser remembers the selected account per proxy across reloads and usage
refreshes. Account ordering does not change the choice. If the account is
removed, the first remaining account is displayed. A selected account that
fails to load remains selected and displays unavailable instead of another
account's cached reading. Empty pools display no account. All account selection
is display-only; it does not change OAuth credentials or proxy conversation
routing. Window duration determines five-hour, weekly, and other periods.

Clear **Codex OAuth proxy URL** to return to local Codex usage. Claude Code
continues to use BB's local usage data.

## Use

The collapsed strip is designed for quick scanning:

- Select the Claude Code or Codex reading to open its details in place.
- Review the full **5-hour limit**, **weekly limit**, and their reset times.
- Select the same provider again, use the close button, press <kbd>Esc</kbd>,
  or click outside the details to collapse it.
- Select the refresh icon to fetch both providers immediately.

Usage Tracker otherwise refreshes in the background every five minutes. It
also refreshes when the window regains focus or becomes visible after the last
successful fetch has become stale.

## Update or remove

Check for updates and install the latest compatible release with BB:

```sh
bb plugin outdated
bb plugin update usage-tracker
```

Remove it with:

```sh
bb plugin remove usage-tracker
```

## Data and privacy

The plugin reads BB's local `system.usageLimits` data by default. Optional
CLIProxyAPI integration uses a server-side management key to request quota
observations. OAuth access and refresh tokens stay in the proxy; this plugin
does not import them or perform OAuth refresh.

When Antigravity is enabled (the default), the BB server reads the OAuth token
that `agy` saved in `~/.gemini/antigravity-cli/antigravity-oauth-token` or, if
that file is missing, in the macOS keychain. It sends the token only to
Google's Cloud Code API to fetch quotas, and runs `agy models` to renew an
expired session. The plugin does not store the token. Turn off **Enable
Antigravity** in the plugin settings to stop this.

The browser stores the last usage snapshot, provider visibility, and selected
account identifiers in local storage. OAuth and management credentials are
never included in these browser caches.

Usage Tracker runs as a trusted BB frontend content script. Install plugins
only from sources you trust.

## Develop

Clone the repository and run the workspace checks from its root:

```sh
git clone https://github.com/MateoCerquetella/bb-plugins.git
cd bb-plugins
npm install
npm run check
```

For a live Usage Tracker development loop:

```sh
bb plugin install ./plugins/usage-tracker
npm run dev --workspace bb-plugin-usage-tracker
```

The focused plugin commands are also available from the workspace root:

```sh
npm run typecheck --workspace bb-plugin-usage-tracker
npm test --workspace bb-plugin-usage-tracker
npm run build --workspace bb-plugin-usage-tracker
```

## Links

- [npm package](https://www.npmjs.com/package/bb-plugin-usage-tracker)
- [Source repository](https://github.com/MateoCerquetella/bb-plugins)
- [Issue tracker](https://github.com/MateoCerquetella/bb-plugins/issues)
- [MIT license](./LICENSE)
