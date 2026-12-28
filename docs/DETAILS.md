# Toolstat in detail

## Install

Download the file for your computer from the [latest release](https://github.com/MoAndTheMonkeys/toolstat/releases/latest).

| Computer | File |
|---|---|
| Windows | `Toolstat-Setup-<version>-x64.exe` |
| Mac, Apple silicon or Intel, macOS 13 or newer | `Toolstat-<version>-universal.dmg` |
| Debian or Ubuntu | `toolstat_<version>_amd64.deb` |
| Other Linux | `Toolstat-<version>-x86_64.AppImage` |

**Windows** warns you because the installer has no paid certificate.

1. Edge may hold the download. Open its menu (**…**) and choose **Keep**, then **Keep anyway**.
2. Open the file. If Windows says "Windows protected your PC", click **More info**, then **Run anyway**.
3. Toolstat installs for your user only and opens by itself.

If Windows blocks the file with no such button, Smart App Control is on, as on many new Windows 11 PCs. It lets no unsigned app through, so Toolstat can't be installed on that PC for now.

**Mac** blocks the first open, because Apple has not checked the app. Drag Toolstat to Applications and open it once, then click **Done**. Open **System Settings, Privacy & Security**, scroll to Security and click **Open Anyway**. After that it opens normally. After an update, macOS may ask to allow "Toolstat Safe Storage": type your Mac password and press **Always Allow**. It is about the key of your CLIProxyAPI hub; the rest of Toolstat works meanwhile.

**Linux**: on Debian or Ubuntu, run `sudo apt install ./toolstat_<version>_amd64.deb` in the folder of the download. Elsewhere, run `chmod +x Toolstat-<version>-x86_64.AppImage`, then open the file. The `.deb` is the better choice where you can use it: on a system that does not allow Chromium's sandbox, the AppImage starts with that protection off.

The release also has `Toolstat-<version>-universal.zip`. The Mac app updates itself from it, so you don't need to download it.

To check a download yourself, see [Security](../SECURITY.md#check-a-download).

## First run

One screen lists the tools Toolstat found. Until you press **Start** it only looks at which commands and folders exist: it opens no history file, runs no tool and downloads nothing. The one exception is a search you start yourself: **Look in another folder** opens the beginning of the files in the folder you pick, to tell which tool wrote them. **Choose what to read** lets you leave a tool out.

You can change this later: a tool's history in **Settings, Data**, and its limits in **Settings, Limits**. A tool you leave out is still asked for its version number. A tool that appears on your computer later is added by itself: its history is ticked and its limits are checked, unless you left it out on the first screen.

## What it reads

| Tool | Tokens and cost | Plan limits |
|---|---|---|
| Claude Code | Yes | Yes, from 2.1.304 |
| Codex | Yes | Yes, from 0.163.0 |
| Muse Code | Yes | Yes, from 1.4.13 |
| Grok | Yes | Yes, from 1.0.70 |
| Kimi Code | Yes | Yes, from 2.3.2 |
| Antigravity | Yes | Yes, from 1.5.25 |
| OpenCode | Yes | No |
| Hermes Agent | Yes | No |
| Pi | Yes | No |

**Tokens** come from the history files each tool keeps on this computer. Toolstat opens them read-only and never changes them. For OpenCode and Hermes Agent, whose history is a database, two small helper files ending in `-shm` and `-wal` may appear beside it. Chats in a company's own chat app or website are not on your computer, so they cannot be shown.

To name and mark a project, Toolstat also looks in that project's own folder for its icon and its Git name. The icons can be turned off in Settings, Appearance. It reads Grok's settings file to see whether Grok goes through another server.

**Limits** come from asking each installed tool, which answers with its own sign-in. No chat message is sent and no model is called. On ChatGPT Pro and Business Premium, Skydive has no limit of its own: it uses the weekly Codex limit, and that row says so. How much of it Skydive used is not something Codex reports, so Toolstat does not show it. The tools are checked every 5 minutes by default while you use Toolstat, and less often while you are away.

These companies can change their tools at any time. When a tool writes something Toolstat cannot read, Toolstat says so and keeps your earlier history.

## Cost

Cost is an estimate: your tokens at the public API price of each model, from [LiteLLM](https://github.com/BerriAI/litellm)'s list. A subscription costs what your plan costs, not this figure. A model with no public price stays unpriced.

## A CLIProxyAPI hub

This part is off unless you turn it on. If you run your own CLIProxyAPI hub, connect it in Settings, Accounts. Toolstat then asks the hub for its account list and each account's usage page: never a model call, and never an account's sign-in. The hub must use https, unless it is on the same computer. Its management key is kept encrypted with your system's keyring.

The hub reads those usage pages on your behalf, outside the companies' own tools. The requests for Codex and Grok carry Toolstat's name, and those for Claude and Kimi name no app. The one for Antigravity carries the name of Google's app, because that is the only form known to work. Check that each company's terms allow this for your account before you connect one.

## What leaves your computer

- Each tool you allowed contacts its own company to answer the limits check.
- Toolstat downloads the public price list from GitHub.
- At start and once a day it asks GitHub whether a newer Toolstat is out.
- If you connected a hub, Toolstat asks it for limits.

Nothing else. There are no analytics, and crash reports stay on your computer.

## Its own files

| System | Folder |
|---|---|
| Windows | `%APPDATA%\Toolstat` |
| Mac | `~/Library/Application Support/Toolstat` |
| Linux | `~/.config/Toolstat` |

It holds your settings, dashboards, the history already read, limit readings and a log. A tool may delete old history files; Toolstat keeps what it read from them. Uninstalling leaves this folder, so delete it yourself if you want it gone. A computer that had the app under its old name, Usageboard, keeps the folder with that name.

## Updates

When a new version is out, a bar at the top says so. Press **Update**: Toolstat downloads it, checks it against the [release key](../SECURITY.md#updates), installs it and opens again. With the .deb, the system asks for your password. Nothing installs by itself.

## Keys

| Key | Does |
|---|---|
| `1` to `9` | Opens a page; `Alt` with the number works inside a text field |
| `Ctrl Tab` | Next page |
| `Ctrl ,` | Settings (`Cmd ,` on a Mac) |
| `F` | Focus mode: hides the bars |
| `F11` | Full screen |
