# Optional header readouts

In certificate mode the Sketchpad header shows hardware use, and optionally subscription usage. Both read simple JSON, so you can feed them from any tool.

## Hardware

By default Sketchpad samples CPU and RAM itself and shows free space on each drive. It has no GPU reading.

To add GPU figures, run a monitor that serves JSON over HTTP on the PC and set `hardwareMonitorUrl`:

```json
{ "hardwareMonitorUrl": "http://127.0.0.1:8801/api/usage?days=1" }
```

Sketchpad polls it every few seconds and expects:

```json
{
  "latest": { "t": 1797458000, "cpu_pct": 12.5, "ram_pct": 61, "gpu_pct": 4, "vram_pct": 38, "power_w": 41, "temp_c": 39 },
  "series": [{ "t": 1797457940, "cpu_pct": 10, "ram_pct": 61, "gpu_pct": 3 }]
}
```

- `t` is Unix time in seconds.
- `series` holds one point a minute; Sketchpad shows the last hour.
- Leave out any field you don't have. Out-of-range values are ignored.

## Subscription usage

Sketchpad can show how much of each agent subscription's quota you have used, with reset times. It doesn't collect this itself. You supply a collector that writes a snapshot file:

```json
{
  "subscriptionUsage": {
    "snapshot": "C:/Users/sam/.sketchpad-usage/latest.json",
    "refreshCommand": ["C:/Program Files/nodejs/node.exe", "C:/tools/usage-collector.js", "refresh"]
  }
}
```

- `snapshot` turns the readout on. Without it, the readout is hidden.
- `refreshCommand` is optional. It's an argv array, run without a shell, when someone taps **Update**. Exit code 0 or 1 counts as success: 1 means no provider answered. Any other code shows an error.

The snapshot format:

```json
{
  "providers": [
    {
      "provider": "claude",
      "status": "ok",
      "observed_at": "2026-12-17T09:30:00Z",
      "windows": [
        { "window": "5h", "scope": null, "used_pct": 42, "resets_at": "2026-12-17T12:00:00Z" },
        { "window": "weekly", "scope": "Opus", "used_pct": 80, "resets_at": "2026-12-20T00:00:00Z" }
      ]
    }
  ]
}
```

- `provider` is `claude`, `codex` or `antigravity`.
- `window` is `weekly` or a duration such as `5h` or `7d`.
- `scope` names a model-specific limit. Use `null` for the shared quota.
- For `antigravity`, only scopes starting with `Gemini` are shown.
- Readings older than 90 minutes, or with a status other than `ok`, are shown as stale.
