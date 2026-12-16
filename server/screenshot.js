import { execFile } from 'node:child_process';

// Captures every monitor into one PNG. DPI-aware so scaled displays aren't cropped.
const PS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type 'using System;using System.Runtime.InteropServices;public class SpDpi{[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();}'
[SpDpi]::SetProcessDPIAware() | Out-Null
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$bmp.Save($env:SP_SHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
`;

export function captureDesktop(outPath) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Desktop screenshots are Windows-only'));
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT],
      { env: { ...process.env, SP_SHOT_PATH: outPath }, windowsHide: true, timeout: 20_000 },
      (err, _stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(outPath)),
    );
  });
}
