/** A form shares one request across its sign-in methods. A successful request
 * stays locked until navigation or an explicit change of email. */
export function accountSubmit() {
  let pending: symbol | null = null;
  return {
    get active() { return pending !== null; },
    reset() { pending = null; },
    async send(request: () => Promise<Response>) {
      if (pending !== null) return;
      const attempt = Symbol();
      pending = attempt;
      try {
        const response = await request();
        if (pending !== attempt) return;
        if (!response.ok) pending = null;
        return response;
      } catch (error) {
        if (pending !== attempt) return;
        pending = null;
        throw error;
      }
    },
  };
}
