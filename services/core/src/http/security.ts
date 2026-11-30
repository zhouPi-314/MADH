import type {
  FastifyReply,
  FastifyRequest,
} from 'fastify';

export const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
} as const;

export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) {
    return false;
  }

  try {
    const parsed = new URL(`http://${host}`);
    return parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function reject(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.status(statusCode).send({
    error: {
      code,
      message,
    },
  });
}

export function assertSameOriginMutation(
  request: FastifyRequest,
  reply: FastifyReply,
): boolean {
  const host = request.headers.host;
  const requestOrigin = request.headers.origin;
  const marker = request.headers['x-madh-request'];

  if (
    !host ||
    requestOrigin !== `http://${host}` ||
    marker !== '1'
  ) {
    reject(
      reply,
      403,
      'origin_rejected',
      'request origin or mutation marker is invalid',
    );
    return false;
  }

  return true;
}
