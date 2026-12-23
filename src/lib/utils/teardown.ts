/**
 * Runs every cleanup step, even when an earlier one throws. After an update or
 * reload of the extension, calls into its APIs throw inside the pages that are
 * still open, and the timers and UI must be removed regardless.
 */
export function teardown(...steps: Array<() => void>): void {
  for (const step of steps) {
    try {
      step();
    } catch {
      // The extension context is gone.
    }
  }
}
