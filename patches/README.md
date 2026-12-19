# Dependency Patches

This document tracks local dependency patches managed through `pnpm patch`.

Patches are automatically applied during dependency installation and must be reviewed when upgrading the affected dependencies.

## Active Patches

### Vue Sonner — 2.0.9

- **File:** `vue-sonner@2.0.9.patch`
- **Reason:** Toasts remain visible indefinitely when transitioning from a persistent loading state to a finite-duration success or error state.
- **Fix:** Reset the remaining toast time when transitioning from an infinite to a finite duration.
- **Regression tests:** `vueSonnerDurationPatch.test.js`
- **Tracking issue:** [#544](https://github.com/Translate-It-App/Translate-It/issues/544)

### Removal Criteria

Remove the patch once the upstream fix is available in a compatible release. Verify that the regression tests pass without the patch.

## Maintenance

- Review existing patches before upgrading dependencies.
- Remove patches that are no longer necessary.
- Keep regression tests to prevent regressions.
- Ensure patches remain included in source archives.
