/** The input cannot be read or makes no sense. A wrong payment is not an error: it is an issue in the result. */
export class KashfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KashfError';
  }
}
