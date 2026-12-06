# Publishing to bearcubz.com (GitHub Pages)

`.github/workflows/pages.yml` publishes **only** the folders in its allowlist
(`for item in …`). Anything else in the repository is not served.

## Mandatory prerequisite for every new or changed public application

Before the release is considered deployed:

1. **Allowlist.** Add the application's top-level folder to the `for item in …`
   list in `pages.yml`, in the same commit as the application.
2. **Required entry points.** Add its entry points (at least `<folder>/index.html`,
   plus any sitemap or deep routes that must exist) to `REQUIRED` in
   `infra/pages/verify-artifact.sh`. A top-level folder that is intentionally not
   public goes in `EXCLUDED` instead.
3. **Artifact check.** The workflow runs `verify-artifact.sh` on the staged
   `_site/` folder before upload and fails the deploy if any required entry point
   is missing or any site folder is neither published nor excluded.
4. **Live verification.** A successful push and a green workflow run are not
   proof that the application is live. After the run completes, request every
   public route over HTTPS (expect 200), load the pages in a browser with no page
   errors or security-policy violations, and inspect the deployed artifact
   (`gh run download <run-id>`) for source files, credentials, private records and
   development references.

To check a downloaded artifact locally:

    gh run download <run-id> -D art && tar -xf art/github-pages/artifact.tar -C site
    sh infra/pages/verify-artifact.sh site .

Background: SIGNAL RADIØ Release 1 (`1b9752b`) was committed with a green workflow
run but served 404 because `signal-radio` was missing from the allowlist (fixed in
`29f3359`).
