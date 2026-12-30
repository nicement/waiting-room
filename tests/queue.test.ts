import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import path from 'path';
import Redis from 'ioredis';

const REDIS_URL = process.env.TEST_REDIS_URL;
if (!REDIS_URL) {
  throw new Error('TEST_REDIS_URL is required. The tests run FLUSHDB, so point it at a disposable Redis.');
}

const DESTINATION_URL = 'https://destination.test/';
const FIRST_PORT = 13_900;

const redis = new Redis(REDIS_URL);
let servers: Bun.Subprocess[] = [];

function spawnServer(env: Record<string, string>) {
  const server = Bun.spawn(['bun', 'run', 'src/index.ts'], {
    cwd: path.join(import.meta.dir, '..'),
    env: { ...process.env, REDIS_URL, DESTINATION_URL, RATE_LIMIT_MAX: '1000000', ...env },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  servers.push(server);
  return server;
}

/** 같은 Redis 를 보는 서버를 count 대 띄우고 주소를 돌려준다. */
async function startServers(count: number, env: Record<string, string>): Promise<string[]> {
  return Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const port = FIRST_PORT + index;
      const url = `http://127.0.0.1:${port}`;
      spawnServer({ PORT: String(port), ...env });
      await waitFor(() => fetch(`${url}/waiting-room`).then((res) => res.ok, () => false));
      return url;
    }),
  );
}

async function waitFor(condition: () => Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Condition not met within ${timeoutMs}ms`);
    await Bun.sleep(20);
  }
}

async function join(url: string) {
  const res = await fetch(`${url}/api/queue/join`, { method: 'POST' });
  return (await res.json()) as { status: string; token?: string; ticketId: string; position: number };
}

async function getStatus(url: string, ticketId: string) {
  const res = await fetch(`${url}/api/queue/status`, { headers: { Cookie: `ticketId=${ticketId}` } });
  return (await res.json()) as { status?: string; token: string; position?: number; error?: string };
}

async function countReady(urls: string[], ticketIds: string[]) {
  const statuses = await Promise.all(ticketIds.map((id, index) => getStatus(urls[index % urls.length], id)));
  return statuses.filter(({ status }) => status === 'READY').length;
}

/** 자리 만료를 기다리지 않고 비워, 승격 동작만 따로 확인한다. */
const releaseAllSeats = () => redis.del('system:active_users');

beforeEach(async () => {
  await redis.flushdb();
});

afterEach(async () => {
  servers.forEach((server) => server.kill());
  await Promise.all(servers.map((server) => server.exited));
  servers = [];
});

afterAll(() => redis.quit());

test('자리는 시간이 지나면 반납되고 다음 대기자가 입장한다', async () => {
  const [url] = await startServers(1, { MAX_CAPACITY: '1', SEAT_TTL_SECONDS: '2', ADMISSION_INTERVAL_MS: '50' });

  expect((await join(url)).status).toBe('BYPASS');
  const { ticketId } = await join(url);
  expect((await getStatus(url, ticketId)).status).toBe('WAITING');

  await waitFor(async () => (await getStatus(url, ticketId)).status === 'READY');
}, 10_000);

test('입장 토큰은 자리보다 오래 유효하지 않다', async () => {
  const [url] = await startServers(1, { MAX_CAPACITY: '1', SEAT_TTL_SECONDS: '2', ADMISSION_INTERVAL_MS: '50' });
  const expiresAtMs = (token: string) => JSON.parse(atob(token.split('.')[1])).exp * 1_000;

  const { token } = await join(url);
  expect(expiresAtMs(token!)).toBeLessThanOrEqual(Date.now() + 2_000);

  const { ticketId } = await join(url);
  await waitFor(async () => (await getStatus(url, ticketId)).status === 'READY');
  const first = await getStatus(url, ticketId);
  await Bun.sleep(1_100);
  const second = await getStatus(url, ticketId);
  expect(second.status).toBe('READY');
  expect(expiresAtMs(second.token)).toBe(expiresAtMs(first.token));
});

test('서버 두 대에 동시에 진입해도 정원을 넘지 않는다', async () => {
  const capacity = 5;
  const urls = await startServers(2, { MAX_CAPACITY: String(capacity) });

  const admitted = await Promise.all(
    Array.from({ length: 200 }, async (_, index) => {
      const url = urls[index % 2];
      if (index % 4 < 2) return (await join(url)).status === 'BYPASS';
      const res = await fetch(url, { redirect: 'manual' });
      return res.headers.get('location') === DESTINATION_URL;
    }),
  );

  expect(admitted.filter(Boolean)).toHaveLength(capacity);
});

test('서버 두 대가 동시에 승격해도 정원을 넘지 않는다', async () => {
  const capacity = 3;
  const urls = await startServers(2, { MAX_CAPACITY: String(capacity), ADMISSION_INTERVAL_MS: '1' });

  for (let round = 0; round < 20; round++) {
    await redis.flushdb();
    const joined = await Promise.all(Array.from({ length: 30 }, () => join(urls[0])));
    const waiting = joined.filter(({ status }) => status === 'WAIT').map(({ ticketId }) => ticketId);

    await releaseAllSeats();
    await waitFor(async () => (await countReady(urls, waiting)) > 0);
    await Bun.sleep(20);
    expect(await countReady(urls, waiting)).toBe(capacity);
  }
}, 30_000);

test('떠난 대기자는 건너뛰고 남아 있는 대기자가 입장한다', async () => {
  const [url] = await startServers(1, { MAX_CAPACITY: '1', TICKET_TTL_SECONDS: '1' });

  await join(url);
  const left = await join(url);
  await Bun.sleep(1_200);
  const staying = await join(url);

  await releaseAllSeats();
  await waitFor(async () => (await getStatus(url, staying.ticketId)).status === 'READY', 900);
  expect((await getStatus(url, left.ticketId)).status).toBeUndefined();
});

test('대기열 뒤쪽에서 떠난 사람도 순번에서 빠진다', async () => {
  const [url] = await startServers(1, { MAX_CAPACITY: '1', TICKET_TTL_SECONDS: '2' });
  await join(url);
  const ahead: string[] = [];
  for (let i = 0; i < 100; i++) ahead.push((await join(url)).ticketId);
  await join(url);
  const last = await join(url);
  expect(last.position).toBe(102);

  await waitFor(async () => {
    await Promise.all(ahead.map((id) => getStatus(url, id)));
    await Bun.sleep(200);
    return (await getStatus(url, last.ticketId)).position === 101;
  }, 7_000);
}, 15_000);

test('API 만 쓰는 클라이언트가 응답 본문의 ticketId 로 순번을 조회한다', async () => {
  const [url] = await startServers(1, { MAX_CAPACITY: '1' });
  await join(url);
  const { ticketId } = await join(url);

  const res = await fetch(`${url}/api/queue/status?ticketId=${ticketId}`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: 'WAITING', position: 1 });
});

test('브라우저의 티켓 쿠키는 대기 중에 만료되지 않는다', async () => {
  const [url] = await startServers(1, { MAX_CAPACITY: '1' });
  await join(url);

  const res = await fetch(url, { redirect: 'manual' });
  expect(res.headers.get('location')).toBe('/waiting-room');
  expect(res.headers.get('set-cookie')).toStartWith('ticketId=');
  expect(res.headers.get('set-cookie')).not.toContain('Max-Age');
});

test('순번은 들어온 순서와 같다', async () => {
  const [url] = await startServers(1, { MAX_CAPACITY: '1' });
  await join(url);

  const ticketIds: string[] = [];
  for (let i = 0; i < 300; i++) ticketIds.push((await join(url)).ticketId);

  const positions = await Promise.all(ticketIds.map(async (id) => (await getStatus(url, id)).position));
  expect(positions).toEqual(ticketIds.map((_, index) => index + 1));
});

test('운영 환경에서는 JWT_SECRET 없이 실행되지 않는다', async () => {
  const server = spawnServer({ NODE_ENV: 'production', PORT: String(FIRST_PORT), JWT_SECRET: '' });
  const exitCode = await Promise.race([server.exited, Bun.sleep(3_000)]);
  expect(exitCode).toBe(1);
});
