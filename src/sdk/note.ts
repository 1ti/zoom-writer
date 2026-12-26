import {currentFilePath} from './page';

/** The open file's path if it is a note (not a document or anything else NOTE's host shows). */
export async function openNote(): Promise<string | null> {
  const path = await currentFilePath();
  return path.ok && path.value.endsWith('.note') ? path.value : null;
}
