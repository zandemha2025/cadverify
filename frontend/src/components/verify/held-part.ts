type Receive = (file: File | null, phoneRequired: boolean) => void;
type Read = { email: string; receive: Receive | null; done: boolean };

/** An effect may restart before either lookup completes. Keep one read per
 * account and deliver only to the currently mounted workspace. */
export function createHeldPartReader(
  needsPhone: () => Promise<boolean>,
  takeFile: (email: string) => Promise<File | null>,
) {
  let current: Read | null = null;

  async function read(request: Read) {
    const phoneRequired = await needsPhone();
    if (request !== current) return;
    if (!request.receive) {
      // The user left while usage was loading. Keep the file for their return.
      current = null;
      return;
    }
    const file = await takeFile(request.email);
    if (request !== current) return;
    const receive = request.receive;
    request.done = true;
    request.receive = null;
    receive?.(file, phoneRequired);
  }

  return (email: string, receive: Receive) => {
    if (current?.email !== email) {
      current = { email, receive, done: false };
      void read(current);
    } else if (!current.done) {
      current.receive = receive;
    }
    const request = current;
    return () => {
      if (request.receive === receive) request.receive = null;
    };
  };
}
