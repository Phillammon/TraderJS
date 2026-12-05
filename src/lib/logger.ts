import { config } from "./config.js";

const timestamp = (): string => new Date().toISOString();

export const log = {
  debug: (...args: unknown[]): void => {
    if (config.DEBUG) {
      console.log(`[${timestamp()}] [DEBUG]`, ...args);
    }
  },
  info: (...args: unknown[]): void => {
    console.log(`[${timestamp()}] [INFO]`, ...args);
  },
  warn: (...args: unknown[]): void => {
    console.warn(`[${timestamp()}] [WARN]`, ...args);
  },
  error: (message: string, error?: unknown): void => {
    if (error instanceof Error) {
      console.error(`[${timestamp()}] [ERROR] ${message}`, {
        name: error.name,
        message: error.message,
        stack: error.stack,
      });
    } else {
      console.error(`[${timestamp()}] [ERROR] ${message}`, error);
    }
  },
};
