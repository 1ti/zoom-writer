const mockFilePath = jest.fn();
jest.mock('../src/sdk/page', () => ({currentFilePath: () => mockFilePath()}));
import {openNote} from '../src/sdk/note';

const at = (result: object) => mockFilePath.mockResolvedValueOnce(result);

test.each([
  ['/storage/emulated/0/Note/a.note', true],
  ['/storage/emulated/0/Note/Sub/Lecture 3.note', true],
  ['/storage/emulated/0/Document/paper.pdf', false],
  ['/storage/emulated/0/Note/Lecture.note.bak', false],
  ['', false],
])('only notes are written to: %s', async (path, ok) => {
  at({ok: true, value: path});
  expect(await openNote()).toBe(ok ? path : null);
});

test('a failed lookup is no note', async () => {
  at({ok: false, error: 'x'});
  expect(await openNote()).toBeNull();
});
