import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { OrganizationRunner, workflows } from './runner.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/organization.js', ['organization.js', 'text/javascript']],
  ['/organization.css', ['organization.css', 'text/css']],
]);
const sessionLifetime = 12 * 60 * 60 * 1000;
const secret = (value) => createHash('sha256').update(value).digest();
const matches = (value, digest) => typeof value === 'string' && timingSafeEqual(secret(value), digest);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new RequestError(415, 'Envía una solicitud JSON.');
  }
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > 4096) throw new RequestError(413, 'La solicitud es demasiado grande.');
  }
  try {
    const value = JSON.parse(body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new RequestError(400, 'La solicitud JSON no es válida.');
  }
}

export function createOrganizationServer({ origin, stateFile, ownerToken, ideToken, organization, stepMs = 2500, runClaude }) {
  const publicUrl = new URL(origin);
  const secure = publicUrl.protocol === 'https:';
  if (publicUrl.origin !== origin || (!secure && !(publicUrl.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(publicUrl.hostname)))) {
    throw new Error('ALCHEMIST_WEB_ORIGIN must be an HTTPS origin or an HTTP loopback origin');
  }
  if (ownerToken?.length < 24 || ideToken?.length < 24 || !ownerToken || !ideToken || ownerToken === ideToken) {
    throw new Error('Set distinct ALCHEMIST_WEB_TOKEN and ALCHEMIST_IDE_TOKEN values of at least 24 characters');
  }
  const ownerKey = secret(ownerToken);
  const ideKey = secret(ideToken);
  const runner = new OrganizationRunner(stateFile, stepMs, { runClaude });
  const sessions = new Map();
  const cookieName = secure ? '__Host-alchemist-session' : 'alchemist-session';

  function sessionId(request) {
    return request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  }

  const isOwner = (request) => (sessions.get(sessionId(request)) ?? 0) > Date.now();
  function isIde(request) {
    const authorization = request.headers.authorization;
    return authorization?.startsWith('Bearer ') && matches(authorization.slice(7), ideKey);
  }

  async function route(request, response) {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const { pathname } = new URL(request.url, 'http://localhost');
    if (request.method === 'GET' && pathname === '/healthz') return json(response, 200, { ok: true });
    const asset = request.method === 'GET' && assets.get(pathname);
    if (asset) {
      const [file, contentType] = asset;
      const data = await readFile(new URL(`./public/${file}`, import.meta.url));
      response.writeHead(200, { 'Content-Type': `${contentType}; charset=utf-8` });
      return response.end(data);
    }
    const mutation = request.method === 'POST' || request.method === 'DELETE';
    if (mutation && request.headers.origin !== origin) throw new RequestError(403, 'Abre la consola desde su dirección configurada.');

    if (request.method === 'POST' && pathname === '/api/session') {
      const body = await readJson(request);
      if (!matches(body.token, ownerKey)) throw new RequestError(401, 'La clave de la consola no coincide.');
      for (const [id, expiry] of sessions) if (expiry <= Date.now()) sessions.delete(id);
      if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
      const id = randomBytes(32).toString('base64url');
      sessions.set(id, Date.now() + sessionLifetime);
      response.setHeader('Set-Cookie', `${cookieName}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionLifetime / 1000}${secure ? '; Secure' : ''}`);
      return json(response, 200, { ok: true });
    }
    if (request.method === 'DELETE' && pathname === '/api/session') {
      sessions.delete(sessionId(request));
      response.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
      return json(response, 200, { ok: true });
    }
    if (request.method === 'GET' && pathname === '/api/organization') {
      if (!isOwner(request) && !isIde(request)) throw new RequestError(401, 'Inicia sesión en la consola.');
      return json(response, 200, runner.snapshot(organization));
    }
    if (!isOwner(request)) throw new RequestError(401, 'Inicia sesión en la consola.');
    if (request.method === 'POST' && pathname === '/api/runs') {
      const { workflowId, requestId } = await readJson(request);
      if (typeof workflowId !== 'string' || !workflows.some((item) => item.id === workflowId)
        || typeof requestId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId)) {
        throw new RequestError(400, 'Elige la comprobación disponible y vuelve a intentarlo.');
      }
      const run = runner.start(workflowId, requestId);
      if (!run) throw new RequestError(409, 'Ya hay una comprobación en curso.');
      return json(response, run.created ? 201 : 200, { id: run.id });
    }
    const cancel = /^\/api\/runs\/([\da-f-]{36})\/cancel$/.exec(pathname);
    if (request.method === 'POST' && cancel) {
      if (!runner.cancel(cancel[1])) throw new RequestError(409, 'Esa ejecución ya no está activa.');
      return json(response, 202, { id: cancel[1] });
    }
    throw new RequestError(404, 'Ruta desconocida.');
  }

  const server = createServer((request, response) => {
    route(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      if (!(error instanceof RequestError)) console.error(error);
      json(response, error.status ?? 500, { error: error.status ? error.message : 'La consola no pudo responder.' });
    });
  });
  return { server, stopRunner: () => runner.close() };
}

export function main(env = process.env) {
  const port = Number(env.ALCHEMIST_WEB_PORT ?? 8787);
  const stepMs = Number(env.ALCHEMIST_STEP_MS ?? 2500);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(stepMs) || stepMs < 0 || stepMs > 60000) {
    throw new Error('Invalid server port or check interval');
  }
  const origin = env.ALCHEMIST_WEB_ORIGIN ?? `http://127.0.0.1:${port}`;
  const { server, stopRunner } = createOrganizationServer({
    origin, stateFile: resolve(env.ALCHEMIST_WEB_DATA ?? 'data', 'organization.json'),
    ownerToken: env.ALCHEMIST_WEB_TOKEN, ideToken: env.ALCHEMIST_IDE_TOKEN,
    organization: env.ALCHEMIST_ORG_NAME?.slice(0, 100) || 'Alchemist Coder', stepMs,
  });
  server.listen(port, env.ALCHEMIST_WEB_HOST ?? '127.0.0.1', () => console.log(`Alchemist Coder Web: ${origin}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => void stopRunner().catch(console.error)));
  }
}
