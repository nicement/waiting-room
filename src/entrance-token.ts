import type { FastifyInstance } from 'fastify';

/** 토큰이 자리와 함께 만료되어, 유효한 토큰을 가진 사람 수가 정원을 넘지 않는다. */
export function signEntranceToken(fastify: FastifyInstance, ticketId: string, seatExpiresAt: number): string {
  return fastify.jwt.sign({ ticketId, scope: 'entrance', exp: Math.floor(seatExpiresAt / 1_000) });
}
