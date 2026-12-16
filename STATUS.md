# Status

## Done

- First public version, split from a private single-user build.
- Generic config: `userName`, `machineName`, `projectRoots` (empty by default), optional `hardwareMonitorUrl` and `subscriptionUsage`.
- Built-in CPU and RAM sampler for the hardware widget; GPU needs an external monitor.
- Models is a plain STL viewer with pins, notes and captures. It has a generated phone-stand example in `scratch`.
- `SETUP.md` lets an agent install and configure Sketchpad for someone.
- `npm run check:private` scans for personal data, with personal patterns kept outside the repo.
- `npm test` (98) and `npm run test:e2e` (14) pass.

## Removed from the private build

- Web apps manager and workspace lease readout. Both depended on a private workspace registry.
- Servo and ribbon motion preview for one specific mechanism, and its example models.

## Next

- [ ] Run `SETUP.md` on a clean Windows machine or VM with only one agent CLI installed.
- [ ] Add a CI workflow that runs `npm test` and the generic `check:private` rules.
- [ ] Cross-platform server (macOS, Linux): screenshots, process trees and the PowerShell helpers are Windows-only.
- [ ] GPU readings without an external monitor (for example `nvidia-smi`).
