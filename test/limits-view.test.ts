import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { normalizeClaudeUsage } from '../src/main/limits/claude';
import { museState } from '../src/main/limits/muse';
import { countdown, resetParts, resetSinceRead, shortLimitLabel } from '../src/shared/limit-rows';
import { fmtClock } from '../src/shared/query';
import type { LimitToolId as ToolId, LimitReading, LimitWindow } from '../src/shared/types';
(globalThis as any).window = { toolstat: {} };
const { Heartbeat, ToolLimits } = await import('../src/renderer/src/views/Limits');

const NOW = 1_800_000_000_000;
const NO_READING = { kind: 'no-limits' as const, detail: 'Muse shared no limit reading with this check.', transient: true as const };
const reading = (tool: ToolId, state: LimitReading['state'], ago = 60e3): LimitReading => ({ tool, state, observedAt: NOW - ago, toolVersion: null });
const card = (id: ToolId, good: LimitReading | null, last: LimitReading | null, refresh?: () => void) => {
  const limits = { [id]: { tool: id, lastGood: good, lastAttempt: last, checking: false, nextCheckAt: null, consecutiveFailures: 0 } };
  const snap = { limits, settings: { limitIntervalMin: 5, hiddenLimits: [] } } as any;
  return renderToStaticMarkup(createElement(ToolLimits, { snap, id, source: id, now: NOW, refresh })).replace(/&#x27;/g, "'");
};
const said = (html: string) => html.match(/<span class="lstep"><span>([^<]*)<\/span>/)?.[1];
const buttons = (html: string) => [...html.matchAll(/<button class="btn (?:ghost)?"[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
const rows = (html: string) => html.match(/class="lrow /g)?.length ?? 0;
const win = (w: Partial<LimitWindow>): LimitWindow => ({ id: 'w', label: 'Weekly', usedPercent: 10, resetsAt: null, windowMins: 10080, ...w });
const session = reading('claude', { kind: 'rows', windows: [win({ id: 'session:0', label: 'Session (5 hours)', usedPercent: 23, resetsAt: NOW + 3600e3, windowMins: 300 }), win({ id: 'weekly_scoped:Fable', label: 'Weekly, Fable', resetsAt: NOW + 6 * 86400e3 + 18 * 3600e3 })] });

it("says each state in a plain visible sentence, with what to do about it", () => {
  const next = (id: ToolId, state: LimitReading['state']) => { const html = card(id, null, reading(id, state), () => {}); return [said(html), buttons(html)]; };
  expect(next('muse', NO_READING)).toEqual([NO_READING.detail, ['Retry', 'Hide']]);
  expect(next('codex', { kind: 'signed-out', detail: 'x' })).toEqual(['Codex is signed out.', ['Sign in', 'Retry', 'Hide']]);
  expect(next('codex', { kind: 'no-limits', detail: 'Codex is using an API key, which has no plan limits.' })).toEqual(['Codex is using an API key, which has no plan limits.', ['Retry', 'Hide']]);
  expect(next('claude', { kind: 'old-version', detail: "Version 1.0.0 can't report its limits; 2.1.304 and newer can." })).toEqual(["Version 1.0.0 can't report its limits; 2.1.304 and newer can.", ['Copy update command', 'Retry', 'Hide']]);
  expect(next('muse', { kind: 'old-version', detail: 'Old.' })).toEqual(['Old. Muse updates itself when you open it.', ['Retry', 'Hide']]);
  for (const detail of ['Offline.', 'Offline']) expect(next('grok', { kind: 'error', detail })).toEqual(["Couldn't read. Offline.", ['Retry', 'Hide']]);
  expect(buttons(card('codex', null, reading('codex', { kind: 'signed-out', detail: 'x' })))).toEqual([]);
});

it('says under a saved reading why it is not newer', () => {
  const html = card('claude', session, reading('claude', { kind: 'error', detail: 'Offline.' }, 0), () => {});
  expect(rows(html)).toBe(3);
  expect(said(html)).toBe("Couldn't read. Offline. Showing the reading from 1 min ago.");
});

it('draws one line per window with the short name, the countdown, and the reading age on hover', () => {
  const html = card('claude', session, session);
  expect(rows(html)).toBe(2);
  expect(html).toContain('<span class="lwin">5 h</span>');
  expect(html).toContain('<span class="lwin">Fable</span>');
  expect(html).toContain('<b class="num">1h 0m</b>');
  expect(html).toContain('<b class="num">6d 18h</b>');
  expect(html).toContain('<span class="ltname">Claude</span>');
  expect(html).toMatch(/title="Resets [^"]*· Read from Claude Code at [^"]*, 1 min ago"/);
  expect(html).not.toContain('lwarn');
});

it('names Skydive in the row of a limit it shares and says why on hover, with the bar as it was', () => {
  const codex = (w: Partial<LimitWindow>) => { const r = reading('codex', { kind: 'rows', windows: [win({ usedPercent: 17, resetsAt: NOW + 86400e3, ...w })] }); return card('codex', r, r, () => {}); };
  const html = codex({ skydive: true });
  expect(html).toContain('<span class="lwin">Weekly</span><span class="lalso">incl. Skydive</span>');
  expect(html).toContain('title="Codex Weekly. Skydive has no limit of its own on this plan');
  expect(html).toContain('<span class="pct num">83%</span>');
  expect(html).toContain('aria-label="Codex Weekly: 83% left"');
  expect(codex({})).not.toContain('Skydive');
});

it("keeps Muse's last windows, without a warning, while its service has no reading between sessions and a window is still running", () => {
  const empty = reading('muse', NO_READING, 0);
  for (const sessionReset of [NOW + 3600e3, NOW - 3600e3]) {
    const good = reading('muse', museState({ asOfMs: NOW - 3 * 3600e3, window: { usedPercent: 10, windowDurationMins: 300, resetsAtMs: sessionReset }, weekly: { usedPercent: 40, resetsAtMs: NOW + 86400e3 } }).state, 3 * 3600e3);
    const html = card('muse', good, empty);
    expect(rows(html)).toBe(2);
    expect(html).not.toContain('lwarn');
    expect(html).not.toContain('class="lrow dim');
    expect(html).toContain('<span class="pct num">60%</span>');
  }
});

it("warns once every window of Muse's last reading has reset and its service still has no reading", () => {
  const good = reading('muse', museState({ asOfMs: NOW - 3 * 3600e3, window: { usedPercent: 10, windowDurationMins: 300, resetsAtMs: NOW - 3600e3 }, weekly: { usedPercent: 40, resetsAtMs: NOW - 60e3 } }).state, 3 * 3600e3);
  const html = card('muse', good, reading('muse', NO_READING, 0));
  expect(html).toContain('class="lrow dim');
  expect(html).toMatch(/class="lwarn" title="Muse shared no limit reading with this check\./);
});

it("warns when Muse's last reading had no window still running, even one whose resets came before the reading", () => {
  const good = reading('muse', museState({ asOfMs: NOW - 3 * 3600e3, window: { usedPercent: 10, windowDurationMins: 300, resetsAtMs: NOW - 5 * 3600e3 }, weekly: { usedPercent: 40, resetsAtMs: NOW - 4 * 3600e3 } }).state, 3 * 3600e3);
  const html = card('muse', good, reading('muse', NO_READING, 0));
  expect(html.match(/<b class="num">Due<\/b>/g)?.length).toBe(2);
  expect(html).toContain('class="lrow dim');
  expect(html).toMatch(/class="lwarn" title="Muse shared no limit reading with this check\./);
});

it('does not rule out a saved Claude plan when the current connection reports no limits', () => {
  const text = said(card('claude', null, reading('claude', normalizeClaudeUsage({ rate_limits_available: false, rate_limits: {} }, false), 0), () => {}));
  expect(text).not.toMatch(/billed by usage|Signed in with an API key/);
  expect(text).not.toMatch(/no Claude plan sign-in|signed out/i);
  expect(text).toMatch(/hub.*API.*plan.*Retry/i);
});

it('Heartbeat with no response says it covers this computer only', () => {
  const html = renderToStaticMarkup(createElement(Heartbeat, { records: [], now: NOW, name: () => '', color: () => '' }));
  expect(html).toContain('No model has recorded a response on this computer in the last hour.');
});

it('a definitive no-limits answer still replaces earlier windows', () => {
  const html = card('claude', session, reading('claude', { kind: 'no-limits', detail: 'API key account.' }, 0), () => {});
  expect(html).not.toContain('role="meter"');
  expect(said(html)).toBe('API key account.');
});

it('marks a saved reading whose latest check failed, without hovering', () => {
  const failed = reading('claude', { kind: 'error', detail: 'offline' }, 0);
  const html = card('claude', session, failed);
  expect(html).toContain('class="lwarn" title="Latest check failed. Showing the reading from 1 min ago."');
  expect(html).toContain('class="lrow dim');
});

it('gives the check button only to the first line of a tool on the Limits page', () => {
  expect(card('claude', session, session, () => {}).match(/class="btn ghost lcheck/g)?.length).toBe(1);
  expect(card('claude', session, session)).not.toContain('lcheck');
});

it('shortens window names without changing other labels', () => {
  expect(shortLimitLabel('Session (5 hours)')).toBe('5 h');
  expect(shortLimitLabel('Weekly, all models')).toBe('Weekly');
  expect(shortLimitLabel('Weekly, Fable')).toBe('Fable');
  expect(shortLimitLabel('Weekly, Gemini models', ['Weekly, Gemini models', 'Session (5 hours), Gemini models'])).toBe('Weekly, Gemini models');
  expect(shortLimitLabel('Weekly, Fable', ['Session (5 hours)', 'Weekly, all models', 'Weekly, Fable'])).toBe('Fable');
  expect(shortLimitLabel('Spend limit')).toBe('Spend limit');
  expect(shortLimitLabel('Monthly, code')).toBe('Monthly, code');
});

it('counts down in days and hours, then hours and minutes, with the clock time under a reset within a day', () => {
  expect(countdown(6 * 86400e3 + 18 * 3600e3 + 20 * 60e3)).toBe('6d 18h');
  expect(countdown(85 * 60e3)).toBe('1h 25m');
  expect(countdown(10e3)).toBe('1m');
  expect(resetParts(win({ resetsAt: NOW + 21 * 3600e3 }), NOW).small).toBe(fmtClock(NOW + 21 * 3600e3));
  expect(resetParts(win({ resetsAt: NOW + 25 * 3600e3 }), NOW).small).not.toBe(fmtClock(NOW + 25 * 3600e3));
  expect(resetParts(win({ resetsAt: NOW - 1 }), NOW).big).toBe('Due');
});

it('draws amber only for a low row, so a full row that resets within a day keeps a plain countdown', () => {
  const css = readFileSync(join(__dirname, '../src/renderer/src/styles.css'), 'utf8');
  const amber = [...css.matchAll(/([^{}]+)\{[^}]*\bcolor:\s*var\(--warn\)/g)].map((m) => m[1].trim()).filter((s) => /\.l(row|reset)\b/.test(s));
  expect(amber).toEqual(['.lrow.low .pct']);
  const full = reading('muse', { kind: 'rows', windows: [win({ id: 'muse:window', label: 'Session (5 hours)', usedPercent: 0, resetsAt: NOW + 2 * 3600e3, windowMins: 300 })] });
  const html = card('muse', full, full);
  expect(html).toContain('<span class="pct num">100%</span>');
  expect(html).not.toContain('lrow low');
});

it('says what an absent reset means, and keeps a money note in the hover', () => {
  expect(resetParts(win({ usedPercent: 0, windowMins: 300 }), NOW)).toMatchObject({ big: '–', small: 'not started' });
  expect(resetParts(win({}), NOW).full).toBe('Reset time not reported');
  expect(resetParts(win({ note: '$250.00 of $250.00 used' }), NOW).full).toBe('$250.00 of $250.00 used. Reset time not reported');
});

it('shows a money limit with no percent as its amount in place of the bar', () => {
  const credits = reading('claude', { kind: 'rows', windows: [win({ id: 'credits', label: 'Usage credits', usedPercent: null, windowMins: null, note: '$12.34 used · out of credits' })] });
  const html = card('claude', credits, credits);
  expect(html).toContain('<span class="ltag amount wide" title="$12.34 used · out of credits" aria-label="Claude Code Usage credits: $12.34 used · out of credits">$12.34 used · out of credits</span>');
  expect(html).not.toContain('class="pct num"');
  expect(html).not.toContain('role="meter"');
});

it('shows credits turned off as Off, with the amount only above $0, and says why in the hover', () => {
  const off = (amount_minor: number) => reading('claude', normalizeClaudeUsage({ rate_limits_available: true, rate_limits: { five_hour: null, seven_day: null, spend: { used: { amount_minor, currency: 'USD', exponent: 2 }, limit: null, enabled: false, disabled_reason: 'out_of_credits' }, extra_usage: { is_enabled: false, credits_ever_enabled: true } } }, true));
  const chip = (html: string) => html.match(/<span class="ltag amount[^"]*" title="([^"]*)"[^>]*>([^<]*)<\/span>/)?.slice(1);
  const spent = card('claude', off(1234), off(1234));
  expect(chip(spent)).toEqual([expect.stringContaining('out of credits'), 'Off · $12.34 used']);
  expect(spent).toMatch(/class="lreset" title="[^"]*out of credits/);
  expect(chip(card('claude', off(0), off(0)))).toEqual([expect.stringContaining('out of credits'), 'Off']);
});

it('shows a window with no percentage reported as its reason and its reset, never a bar', () => {
  const grok = reading('grok', { kind: 'rows', windows: [win({ id: 'grok:period', label: 'Weekly', usedPercent: null, resetsAt: NOW + 6 * 86400e3, note: 'Under 1% so far' })] });
  const html = card('grok', grok, grok);
  expect(html).toContain('>Under 1% so far</span>');
  expect(html).not.toContain('role="meter"');
  expect(html).toContain('<b class="num">6d 0h</b>');
});

it('shows a money limit with a percent as its amounts and its percent', () => {
  const spend = reading('claude', { kind: 'rows', windows: [win({ id: 'spend:x', label: 'Spend limit', usedPercent: 100, windowMins: null, note: '$250.00 of $250.00 used' })] });
  const html = card('claude', spend, spend);
  expect(html).toContain('>$250.00 of $250.00 used</span><span class="pct num">0%</span>');
});

it('never shows a reset under a day as "1d 0h"', () => {
  expect(countdown(24 * 3600e3 - 20e3)).toBe('23h 59m');
});

it('marks a running check in the widget, which has no button', () => {
  const limits = { claude: { tool: 'claude', lastGood: session, lastAttempt: session, checking: true, nextCheckAt: null, consecutiveFailures: 0 } };
  const html = renderToStaticMarkup(createElement(ToolLimits, { snap: { limits, settings: { limitIntervalMin: 5, hiddenLimits: [] } } as any, id: 'claude', source: 'claude', now: NOW, compact: true }));
  expect(html.match(/class="lspin"/g)?.length).toBe(1);
});

it('leaves the tool name to its glyph in the widget when an account tag shows', () => {
  const limits = { claude: { tool: 'claude', lastGood: session, lastAttempt: session, checking: false, nextCheckAt: null, consecutiveFailures: 0 } };
  const view = (compact: boolean, account?: string) => renderToStaticMarkup(createElement(ToolLimits, { snap: { limits, settings: { limitIntervalMin: 5, hiddenLimits: [] } } as any, id: 'claude', source: 'claude', account, now: NOW, compact }));
  expect(view(true, 'Second')).not.toContain('class="ltname"');
  expect(view(true, 'Second')).toContain('<span class="sr">Claude</span>');
  expect(view(true, 'Second')).toContain('<span class="lacct">Second</span>');
  expect(view(true, 'Second')).toContain('Claude Code (Second)');
  expect(view(false, 'Second')).toContain('class="ltname"');
  expect(view(true), 'the glyph names the tool, the line its window').toContain('<span class="sr">Claude</span><span class="lwin">');
});

it('an hourly reading is not called stale; one older than two hours is, with its age', () => {
  expect(card('claude', { ...session, observedAt: NOW - 100 * 60e3 }, { ...session, observedAt: NOW - 100 * 60e3 })).not.toContain('lwarn');
  expect(card('claude', { ...session, observedAt: NOW - 121 * 60e3 }, { ...session, observedAt: NOW - 121 * 60e3 })).toContain('Saved reading from 2h 1m ago: checks have not been landing.');
});

it('drops the old percent of a window whose reset time has passed, and keeps the windows still running', () => {
  const kept = reading('muse', { kind: 'rows', windows: [win({ id: 'muse:window', label: 'Session', usedPercent: 95, resetsAt: NOW - 60e3, windowMins: 300 }), win({ id: 'muse:weekly', label: 'Weekly', usedPercent: 40, resetsAt: NOW + 3 * 86400e3 })] }, 30 * 60e3);
  const empty = reading('muse', { kind: 'no-limits', detail: 'Muse shared no limit reading with this check.', transient: true }, 60e3);
  const html = card('muse', kept, empty);
  expect(html).toContain('>Reset: waiting for a new reading</span>');
  expect(html).not.toContain('>5%<');
  expect(html).toContain('>60%<');
});

it('keeps what a tool reports after the reset time, such as a spend limit still sending last period dollars', () => {
  const spend = reading('claude', { kind: 'rows', windows: [win({ id: 'spend:x', label: 'Spend limit', usedPercent: 100, resetsAt: NOW - 3600e3, windowMins: null, note: '$250.00 of $250.00 used' })] }, 60e3);
  const html = card('claude', spend, spend);
  expect(html).toContain('>$250.00 of $250.00 used</span>');
  expect(html).not.toContain('Reset: waiting');
});

it('counts a window as reset only when the reading predates its reset', () => {
  const w = win({ resetsAt: NOW - 60e3 });
  expect(resetSinceRead(w, NOW - 120e3, NOW)).toBe(true);
  expect(resetSinceRead(w, NOW - 30e3, NOW)).toBe(false);
  expect(resetSinceRead(win({ resetsAt: NOW + 60e3 }), NOW - 120e3, NOW)).toBe(false);
  expect(resetSinceRead(win({ resetsAt: null }), NOW - 120e3, NOW)).toBe(false);
});

it('still says that the latest check failed after the clock was set back', () => {
  const html = card('claude', session, reading('claude', { kind: 'error', detail: 'Offline.' }, 86400e3), () => {});
  expect(said(html)).toMatch(/^Couldn't read\. Offline\./);
  expect(html).toContain('lwarn');
});

it("keeps a widget's line to a few words, with the whole sentence on hover, so it never prints over the next row", () => {
  const detail = 'A long sentence about why this tool reports no plan limits and what to do about it.';
  const html = card('muse', null, reading('muse', { kind: 'no-limits', detail }));
  expect(html).toContain(`<span class="lstep brief" title="${detail}"><span>No plan limits reported</span></span>`);
  expect(rows(card('claude', session, reading('claude', { kind: 'error', detail: 'Offline.' }, 0)))).toBe(2);
});
