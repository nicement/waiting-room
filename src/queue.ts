import { randomUUID } from 'crypto';
import type Redis from 'ioredis';
import type { Result } from 'ioredis';
import { config } from './config/env';
import { REDIS_KEYS } from './constants';

type TicketReply = [seatExpiresAt: number, position: number];

declare module 'ioredis' {
  interface RedisCommander<Context> {
    joinQueue(...args: (string | number)[]): Result<TicketReply, Context>;
    readTicket(...args: (string | number)[]): Result<TicketReply, Context>;
    admitWaiting(...args: (string | number)[]): Result<[promoted: number, removed: number], Context>;
  }
}

/** 서버마다 시계가 달라도 만료 판단이 같도록 Redis 시각을 쓴다. */
const NOW = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
`;

/**
 * 정원 확인과 추가 사이에 다른 요청이 끼어들면 정원을 넘으므로 각각을 Lua 스크립트 하나로 묶는다.
 * Redis 가 스크립트를 한 번에 하나씩 실행하므로 서버가 여러 대여도 결과가 같다.
 */
export const queueScripts = {
  joinQueue: {
    numberOfKeys: 4,
    lua: `${NOW}
local active, queue, heartbeats, sequence = unpack(KEYS)
local ticketId, capacity, seatTtl, ticketTtl = ARGV[1], tonumber(ARGV[2]), ARGV[3], ARGV[4]

if redis.call('ZCARD', queue) == 0 and redis.call('ZCOUNT', active, '(' .. now, '+inf') < capacity then
  redis.call('ZADD', active, now + seatTtl, ticketId)
  return { now + seatTtl, 0 }
end

redis.call('ZADD', queue, redis.call('INCR', sequence), ticketId)
redis.call('ZADD', heartbeats, now + ticketTtl, ticketId)
return { 0, redis.call('ZRANK', queue, ticketId) + 1 }
`,
  },
  readTicket: {
    numberOfKeys: 3,
    lua: `${NOW}
local active, queue, heartbeats = unpack(KEYS)
local ticketId, ticketTtl = ARGV[1], ARGV[2]

local seatExpiresAt = tonumber(redis.call('ZSCORE', active, ticketId) or 0)
if seatExpiresAt > now then
  return { seatExpiresAt, 0 }
end

local rank = redis.call('ZRANK', queue, ticketId)
if not rank then
  return { 0, 0 }
end
redis.call('ZADD', heartbeats, now + ticketTtl, ticketId)
return { 0, rank + 1 }
`,
  },
  admitWaiting: {
    numberOfKeys: 3,
    lua: `${NOW}
local active, queue, heartbeats = unpack(KEYS)
local capacity, seatTtl = tonumber(ARGV[1]), ARGV[2]

redis.call('ZREMRANGEBYSCORE', active, '-inf', now)

local left = redis.call('ZRANGEBYSCORE', heartbeats, '-inf', now)
for _, ticketId in ipairs(left) do
  redis.call('ZREM', queue, ticketId)
end
redis.call('ZREMRANGEBYSCORE', heartbeats, '-inf', now)

local free = capacity - redis.call('ZCARD', active)
if free <= 0 then
  return { 0, #left }
end

local promoted = redis.call('ZPOPMIN', queue, free)
for i = 1, #promoted, 2 do
  redis.call('ZADD', active, now + seatTtl, promoted[i])
  redis.call('ZREM', heartbeats, promoted[i])
end
return { #promoted / 2, #left }
`,
  },
};

const { ACTIVE_USERS, WAIT_QUEUE, HEARTBEATS, SEQUENCE } = REDIS_KEYS;
const SEAT_TTL_MS = config.SEAT_TTL_SECONDS * 1_000;
const TICKET_TTL_MS = config.TICKET_TTL_SECONDS * 1_000;

export type Ticket =
  | { ticketId: string; admitted: true; seatExpiresAt: number }
  | { ticketId: string; admitted: false; position: number };

/** 자리가 있고 대기자가 없으면 바로 입장시키고, 아니면 대기열 맨 뒤에 세운다. */
export async function joinQueue(redis: Redis): Promise<Ticket> {
  const ticketId = randomUUID();
  const [seatExpiresAt, position] = await redis.joinQueue(
    ACTIVE_USERS, WAIT_QUEUE, HEARTBEATS, SEQUENCE,
    ticketId, config.MAX_CAPACITY, SEAT_TTL_MS, TICKET_TTL_MS,
  );
  return seatExpiresAt ? { ticketId, admitted: true, seatExpiresAt } : { ticketId, admitted: false, position };
}

/** 대기 중인 티켓은 조회할 때마다 이탈 판정 시각이 뒤로 밀린다. */
export async function readTicket(redis: Redis, ticketId: string): Promise<Ticket | null> {
  const [seatExpiresAt, position] = await redis.readTicket(
    ACTIVE_USERS, WAIT_QUEUE, HEARTBEATS,
    ticketId, TICKET_TTL_MS,
  );
  if (seatExpiresAt) return { ticketId, admitted: true, seatExpiresAt };
  return position ? { ticketId, admitted: false, position } : null;
}

/** 만료된 자리와 떠난 대기자를 치운 뒤, 남은 자리만큼 앞에서부터 입장시킨다. */
export async function admitWaiting(redis: Redis) {
  const [promoted, removed] = await redis.admitWaiting(
    ACTIVE_USERS, WAIT_QUEUE, HEARTBEATS,
    config.MAX_CAPACITY, SEAT_TTL_MS,
  );
  return { promoted, removed };
}
