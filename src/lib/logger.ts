type LogMeta = Record<string, unknown> | unknown;

function formatMeta(meta: LogMeta): unknown {
  if (meta instanceof Error) {
    return {
      name: meta.name,
      message: meta.message,
      cause: meta.cause instanceof Error ? meta.cause.message : meta.cause,
    };
  }
  return meta;
}

export const logger = {
  info(event: string, meta?: LogMeta): void {
    if (meta === undefined) {
      console.info(event);
      return;
    }
    console.info(event, formatMeta(meta));
  },

  warn(event: string, meta?: LogMeta): void {
    if (meta === undefined) {
      console.warn(event);
      return;
    }
    console.warn(event, formatMeta(meta));
  },

  error(event: string, meta?: LogMeta): void {
    if (meta === undefined) {
      console.error(event);
      return;
    }
    console.error(event, formatMeta(meta));
  },
};
