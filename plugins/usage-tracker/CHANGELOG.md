# Changelog

All notable changes to Usage Tracker are documented here.

## Unreleased

### Added

- Approved C account switcher: choose which proxy account appears in the compact
  footer; remember the choice per proxy and show account-specific quota details.
  Selecting a displayed account does not change proxy conversation routing.

- Optional CLIProxyAPI v8 management integration for Codex OAuth accounts.
  Shows enabled accounts, plans, quota groups, and resets without local Codex
  login or copying provider tokens. Management credentials stay on the server.

### Changed

- The sidebar loads Claude Code, Codex, and Antigravity separately and no longer
  waits for other installed providers. One slow or failing provider no longer
  delays the others.

### Fixed

- Restore the original collapsed sidebar footprint and spacing while keeping
  the expanded account view and switching behavior unchanged.

- Restore usage bar warning colors: amber at 80% and red at 95%, for both
  providers and account details.

- Match Claude and Codex footer shapes and hide account plan labels while
  preserving email-based account selection and remembered usage display.

- Preserve the full Claude and Codex percentage readings beside the account
  switcher, with compact controls when the sidebar is narrowed.

- Classify proxy quota windows by duration, including a weekly primary window.
- Keep successful proxy account readings visible when another account fails,
  and avoid mixing cached local or removed-account readings into proxy usage.

## 0.1.2 - 2026-08-17

### Changed

- Migrated development types to the published `@get-bb/plugin-sdk` package
  and raised the minimum BB version to 0.38.

## 0.1.1 - 2026-08-12

### Added

- Independent settings for showing or hiding Claude Code and Codex usage in
  the sidebar footer. Both providers remain enabled by default.

### Changed

- Provider visibility updates live after settings are saved, and the compact
  strip adapts its layout when only one provider is enabled.
- A single enabled provider now forms a compact right-aligned group with its
  refresh control, rather than retaining the full two-provider width.
- Disabling both providers hides the Usage Tracker sidebar row.

## 0.1.0 - 2026-08-11

### Added

- Initial release with compact Claude Code and Codex five-hour and weekly
  usage limits, expandable reset details, manual refresh, and last-known value
  retention.
