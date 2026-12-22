// The main process side of a terminal copy (IPC clipboard:write).

const CLIPBOARD_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Writes `text` if it comes from the main window and is not too large.
 * @param {unknown} sender the IPC event's sender
 * @param {unknown} text
 * @param {{ webContents: unknown, isDestroyed(): boolean } | null} mainWindow
 * @param {{ writeText(text: string): unknown }} clipboard
 */
function writeClipboard(sender, text, mainWindow, clipboard) {
  if (!mainWindow || mainWindow.isDestroyed() || sender !== mainWindow.webContents) return false;
  if (typeof text !== 'string' || !text || Buffer.byteLength(text) > CLIPBOARD_MAX_BYTES) return false;
  clipboard.writeText(text);
  return true;
}

module.exports = { writeClipboard, CLIPBOARD_MAX_BYTES };
