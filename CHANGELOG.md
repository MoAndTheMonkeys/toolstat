# What's new

## 0.6.4

Toolstat has a new logo: a gauge with one eye.

- The eye follows the dial once when the app opens, and circles while it loads. It stays still when motion is set to reduced, in Settings or in your system.
- Nothing else changed: your limits, costs and settings stay as they are.

## 0.6.3

On a Mac, the window no longer stays empty when macOS asks for your password.

- This happened after an update, to people who connected a CLIProxyAPI hub. Now the window shows and your history is read while the question is open. Press **Always Allow** to read the hub's limits.
- On Linux with the AppImage, an update from 0.6.1 or older closes Toolstat without opening it again: open it yourself, this one time.

## 0.6.2

Turn any tool on or off in Settings, and many faults are fixed.

**Limits**

- Every tool on the Limits page now has its switch in Settings, also one that is signed out or has no reading yet.
- Limits of an account you signed out of no longer come back, and two folders with the same account show the better reading.
- In a Limits widget, a long message no longer prints over the rows beside it.
- Toolstat finds Codex's desktop app on Windows, and tools in folders with unusual names.

**History and figures**

- Replies that were left out are counted: files with a byte order mark, forked Codex chats, and a history with one damaged entry.
- After this update Toolstat reads your history once more from the start, which can take a few minutes. Nothing is lost.
- Unticking a folder removes its use for good, and a full disk or a locked database no longer leaves wrong figures.
- In countries where the clock change skips midnight, the first hour counts on the right day.
- Projects, models and tools have colours you can tell apart.

**The app**

- History that a tool writes for the first time shows by itself within a minute, without a restart.
- The first opening shows the page at once, while the history is still being read.
- Settings and dashboards survive a power cut.
- A stalled update gives up and says so.
- A page that fails says so, and the other pages keep working.
- On Linux with the AppImage, this one update closes Toolstat without opening it again: open it yourself. Later updates open it for you.
- Every page fits a small window, and the charts work with a keyboard and a screen reader.

## 0.6.1

Accounts from a CLIProxyAPI hub keep showing after 1 January 2027.

- CLIProxyAPI closes the addresses Toolstat asked for hub accounts on that day. Toolstat now asks its new ones, and still reads a hub from before them.
- An installed copy shows only its own page, whatever a developer's setting on the computer says.
- The logo has a new drawing and colour.
- From this version, Toolstat is under the GNU Affero General Public License, version 3 only. A copy taken before under the MIT licence stays under it.

## 0.6.0

The app is now called Toolstat, with a new logo, and it is open source.

- Coming from Usageboard, its old name: your settings, dashboards and history stay as they were.
- Updates are accepted only when Toolstat's own release key signed them.
- Settings says plainly that Toolstat is not made by the companies whose tools it reads.
