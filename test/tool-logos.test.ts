import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TOOL_IDS, LIMIT_TOOLS, TOOL_NAMES } from '../src/shared/types';
(globalThis as any).navigator ??= { userAgent: '' };
const { Glyph } = await import('../src/renderer/src/ui');

it('draws each tool as its own logo, named in the hover', () => {
  const tools = [...new Set([...TOOL_IDS, ...LIMIT_TOOLS])];
  const marks = tools.map((tool) => renderToStaticMarkup(createElement(Glyph, { tool })));
  for (const [i, html] of marks.entries()) {
    expect(html).toMatch(new RegExp(`^<span class="glyph" aria-hidden="true" title="${TOOL_NAMES[tools[i]]}"><svg [^>]*viewBox="0 0 24 24"`));
    expect(html).not.toMatch(/<title>|width="1em"/);
  }
  expect(new Set(marks).size).toBe(tools.length);
});
