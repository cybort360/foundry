// Self-test for the accessibility scan used by the visual review: it must flag planted problems
// (low contrast, an unlabelled control, an unnamed button) and leave readable text alone.
import {test, expect, a11yFindings} from './fixtures.ts';

test('a11y scan detects planted problems', async ({page}) => {
  await page.setContent('<main><p style="color:#c8c8c8;background:#fff">Low contrast words</p><input type="text"><button></button><p style="color:#222">Fine</p></main>');
  const f = await a11yFindings(page);
  expect(f.some(x => x.startsWith('contrast'))).toBe(true);
  expect(f.some(x => x.startsWith('unlabelled control'))).toBe(true);
  expect(f.some(x => x.startsWith('unnamed button'))).toBe(true);
  expect(f.some(x => x.includes('Fine'))).toBe(false);
});
