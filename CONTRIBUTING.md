# Contributing

Use English in issues, documentation and pull requests. Include the browser version, tracker layout, keyboard profile and exact steps. For playback issues, include position, row, channel and effect. Attach only material you may redistribute. Never attach personal library backups or credentials.

Create a branch off main. Use Node 22, npm, OpenSSL, FFmpeg and ffprobe. Run `npm ci`, `npx playwright install chromium`, `npm run build:server` and `npm test`. On Linux install Chromium system dependencies with `npx playwright install --with-deps chromium`. Tests use temporary browser profiles. The public suite covers the classic tracker and PWA without downloading model weights. Add a small regression test using original synthetic data.

Keep the four-channel workflow and ProTracker defaults. Document any extension. Preserve the licenses. Submit a pull request against main. Generated server files, personal recordings and large model files stay out of Git.

## Maintainers

After CI passes, tag the reviewed main commit with the package version prefixed by v. Download the verified server-package artifact for that exact commit. Publish its ZIP and checksums as release assets on the tag. The Pages workflow verifies and deploys the released server ZIP. To redeploy, run Publish stable release on that tag. Use a new version for changes. To verify a local package, run `npm run package` after the server build. For a migration ZIP, supply the earlier official server ZIP as the argument to the packaging script. Upload the verified migration ZIP with its checksum only for that exact baseline.
