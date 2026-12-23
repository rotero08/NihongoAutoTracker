# Release Process & Store Automation

This project uses GitHub Actions to automate building, submitting, and updating the NihongoAutoTracker extension on the Firefox Add-ons Store (AMO).

---

## How to Release a New Version

The release workflow is automated. You do not need to manually modify the version strings in your configuration files before running the deployment command.

### Step 1: Push your current updates to the main branch
Before creating a release, check your changes, then commit and push them. Add files by name (or with `git add -p`) rather than with `git add .`, so that nothing local ends up in the repository:
```bash
pnpm compile && pnpm test
git status
git add <files>
git commit -m "feat: add feature updates"
git push origin main
```

### Step 2: Run the Release Script
Run the built-in release helper in your project root. The working tree must be clean:
```bash
pnpm release
```

1. **Select Version Type:** Use the **Up/Down Arrow Keys** to navigate and press **Enter** to choose your semantic version bump (Patch, Minor, or Major). DO NOT MANUALLY CHANGE THE VERSION INSIDE `wxt.config.ts` or `package.json`.
2. **Select Release Type:** Use the **Up/Down Arrow Keys** to choose the publication routing:
   * **Public Release:** Publishes immediately once approved. Requires mandatory release notes.
   * **Draft Release:** Saves as a draft on GitHub. Release notes are optional.
3. **Write Release Notes (Git style):** 
   * The script will automatically launch your terminal's default text editor (such as Vim, Nano, or VS Code) containing template comments starting with `#`.
   * Type your notes above the commented section. Any line starting with `#` will be ignored.
   * **Save and exit** the editor to proceed. If you chose a Public Release and close the editor without typing anything, the script will abort the release process cleanly.

---

## How the Automation Flows

1. **Safety Check:** The workflow reads the pushed tag and validates it against the version defined in `wxt.config.ts`. If they do not match, it stops immediately to prevent mismatched deployments.
2. **Checks and Build:** It installs the locked dependencies, type-checks, runs the tests, builds the Firefox extension and zips the Chrome one. A failure here stops the release.
3. **Submission:** The Firefox build is submitted to AMO with the `web-ext` version pinned in `package.json`. If it is approved in time, the signed `.xpi` is downloaded. If AMO is still reviewing it, the run notes that and carries on. Any other submission error (credentials, validation, a version that already exists) marks the run as failed.
4. **GitHub Release:** A separate job, the only one allowed to write to the repository, creates the release with the Chrome `.zip` and, if there is one, the `.xpi`. It runs even when the AMO submission failed.
5. **Automated Fallback:** A scheduled job (`sync-signed-xpi.yml`) runs every 6 hours. It checks AMO to see if a version has been approved since, downloads its `.xpi` and attaches it to the GitHub Release. Versions still pending are skipped without failure emails.

The workflow needs the repository secrets `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` and `AMO_ADDON_ID`. The actions it uses are pinned to commit hashes, with the version in a comment.
