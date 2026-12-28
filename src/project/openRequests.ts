// Songs Finder hands us (double-click / "Open With"). One rule for both the launch and the running
// app: nothing opens during launch except through finishLaunch(); requests never overlap; a request
// that arrives while another is opening waits its turn; only the first file opens, and the rest are
// counted so the UI can say so.

export type OpenRequests = {
  /** A new file arrived (event). Ignored until launch has finished; then it is opened. */
  request: () => Promise<void>;
  /** Launch is over: open what was queued. Resolves true when a file was opened (the last song must not open then);
   *  a file that could not open (refused or failed) resolves false, so the launch goes on to the last song. */
  finishLaunch: () => Promise<boolean>;
};

export function createOpenRequests(
  take: () => Promise<string[]>,
  /** Resolves true when the launch is handled (a song opened, or the user kept the current one); false when the file could not open. */
  openFirst: (path: string, skipped: number) => Promise<boolean>,
): OpenRequests {
  let launching = true;
  let busy = false;
  let again = false;

  // Takes what is queued and opens the first file, looping while more arrives during the open.
  const drain = async (): Promise<boolean> => {
    if (busy) {
      again = true;
      return false;
    }
    busy = true;
    let opened = false;
    try {
      do {
        again = false;
        const paths = await take().catch(() => [] as string[]);
        if (paths.length > 0 && (await openFirst(paths[0], paths.length - 1))) opened = true;
      } while (again);
    } finally {
      busy = false;
    }
    return opened;
  };

  return {
    request: async () => {
      if (launching) return; // left in the queue; finishLaunch takes it
      await drain();
    },
    finishLaunch: async () => {
      launching = false;
      return drain();
    },
  };
}
