# Tablet certificate enrollment

Certificate mode serves Sketchpad over HTTPS and lets in only the devices you enroll, each identified by a client certificate. Sketchpad checks the issuer and the exact certificate fingerprint on page, API and WebSocket requests. PINs, cookies, pairing links and automatic desktop pairing have no effect in this mode. Agent approval callbacks use a separate local-only listener. The Projects view is only available in this mode.

The examples use `https://192.168.1.50:8830`. Use your PC's LAN IPv4 address. Find it with `ipconfig`, or read it from the addresses `npm start` prints.

## Enroll or replace a tablet

This replaces the site identity, so any other enrolled device also needs the new site CA.

1. On the PC, generate an enrollment for the exact address the tablet will visit. The script uses Git for Windows' OpenSSL if present. Set `SKETCHPAD_OPENSSL` if OpenSSL is elsewhere.

   ```powershell
   node scripts/enroll-tablet.mjs https://192.168.1.50:8830
   ```

   It prints a private folder under `data/`.
2. From that folder, copy `Sketchpad-site-ca.cer` and `Sketchpad-tablet.p12` to the tablet over USB. Keep `import-password.txt` on the PC.
3. On Android, open **Settings > Security > Encryption & credentials > Install a certificate**. The exact path varies by device. Install the `.cer` as a **CA certificate** and the `.p12` as a **VPN & app user certificate**, using the password from `import-password.txt`.
4. In `sketchpad.config.json`, set `tabletTls` to the object in the generated `tablet-config.json`. Set `port` to match the address. Restart Sketchpad.
5. In Chrome on the tablet, open the HTTPS address and choose **Sketchpad tablet** if asked. Projects should open with a green connection dot. A device without the certificate should be refused.
6. Delete the copied `.p12` from the tablet's Downloads. Delete the `.p12` and `import-password.txt` from the PC. Keep the other files in the enrollment folder: the server certificate and key, and the client CA and tablet certificates.

## Add an Android phone

1. On the PC, run the script with the address you already use and `--phone`. It makes a separate client authority and phone credential, and leaves the current server files alone.

   ```powershell
   node scripts/enroll-tablet.mjs https://192.168.1.50:8830 --phone
   ```

2. In `sketchpad.config.json`, give `tabletTls` a `devices` list. Move the tablet's `clientCa` and `tabletCert` into its first entry, and add the object from the generated `phone-config.json` as the second. Restart Sketchpad.

   ```json
   "tabletTls": {
     "origin": "https://192.168.1.50:8830",
     "cert": "...",
     "key": "...",
     "devices": [
       { "name": "tablet", "clientCa": "...", "tabletCert": "..." },
       { "name": "phone", "clientCa": "...", "tabletCert": "..." }
     ]
   }
   ```

3. Copy the tablet enrollment's `Sketchpad-site-ca.cer` and the new `Sketchpad-phone.p12` to the phone over USB, and install them as in step 3 above with the phone's password. Choose **Sketchpad phone** in Chrome.
4. Delete the `.p12` from the phone and the PC, and the phone's `import-password.txt`.

To revoke a device, remove its entry from `devices` and restart. Keep at least one entry.

Until those copies are deleted, the `.p12` works as a portable login. If a device is lost, stop Sketchpad until you have removed its entry or enrolled a new one. Certificates expire after a year. Enroll again if the PC's LAN address changes, since the address is part of the HTTPS certificate. Giving the PC a reserved address in your router avoids that.

`npm test` and `npm run test:e2e` generate their own temporary certificates and need OpenSSL and Git.
