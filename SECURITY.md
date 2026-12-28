# Security

## Report a problem

Please report it privately: on GitHub, open the **Security** tab of this repository and choose **Report a vulnerability**. Do not include your own history files or keys.

Fixes go into the newest version only.

## What Toolstat can reach

- It opens the history folders ticked in Settings, Data, read-only. A tool that appears on your computer after the first run is added there and ticked by itself. A tool's sign-in files are never opened.
- It runs the installed tools to ask for their limits. They use their own sign-in.
- A hub's management key, if you save one, is encrypted with the system's keyring; its last four characters are kept readable, to show which key it is, unless the key is shorter than 12. Where no keyring is available Toolstat refuses to store it. The key is sent only to the hub it was saved for, and only over https or on the same computer.
- Its log holds times, checks and errors, not your prompts.

## Updates

Toolstat installs an update only after you press **Update**, and only when the release's list of checksums carries a signature made with Toolstat's own release key (Ed25519). The key is not kept on GitHub, so someone who took over this repository could not send an update to installed copies. The public half is built into the app:

```
03d255734445d83359f66106214e17a1f9367813a4ec44ff1f73428734fb43e7
```

## Check a download

The installers have no paid Windows or Apple certificate. Each release holds `SHA256SUMS.txt` and its signature. With the repository and Node 24, put both files in one folder and run:

```
node scripts/release/sign.mjs verify <folder>/SHA256SUMS.txt
```

It prints "good" when the release key signed the list. Then compare your file's SHA-256 with its line: `Get-FileHash <file>` on Windows, `shasum -a 256 <file>` on Mac and Linux.
