import { RuntimeException } from './runtime.exception.js';

export class UnknownElementException extends RuntimeException {
  constructor(name?: string | symbol, reason?: string) {
    name = name && name.toString();
    super(
      `Nest could not find ${name || 'given'} element ${
        reason
          ? `(${reason})`
          : '(this provider does not exist in the current context)'
      }`,
    );
  }
}
