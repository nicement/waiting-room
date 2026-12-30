import { FastifyInstance } from 'fastify';
import { config } from '../config/env';
import { signEntranceToken } from '../entrance-token';
import { joinQueue, readTicket } from '../queue';
import { QueueStatus, type JoinBypassResponse, type JoinWaitResponse, type StatusReadyResponse, type StatusWaitingResponse, type ErrorResponse } from '../types';

// ──────────────────────────────────────────────
// Swagger Schema Definitions (핸들러와 시각적 분리)
// ──────────────────────────────────────────────

const joinSchema = {
  tags: ['Queue'],
  summary: '대기열 진입',
  description: '사용자가 목적지 서비스에 진입하기 직전에 호출합니다. 수용 가능하면 즉시 입장(BYPASS), 초과 시 대기열에 편입(WAIT)됩니다.',
  response: {
    200: {
      description: '성공 응답',
      type: 'object',
      properties: {
        status: { type: 'string', enum: [QueueStatus.BYPASS, QueueStatus.WAIT], description: 'BYPASS: 즉시 입장 / WAIT: 대기열 편입' },
        token: { type: 'string', description: 'BYPASS 시 발급되는 JWT 토큰' },
        ticketId: { type: 'string', description: 'WAIT 시 발급되는 대기표 ID' },
        position: { type: 'number', description: 'WAIT 시 현재 대기 순번' },
      },
    },
  },
} as const;

const statusSchema = {
  tags: ['Queue'],
  summary: '대기열 상태 확인 (Polling)',
  description: '대기 중인 클라이언트가 3~5초 주기로 호출하여 자신의 순번을 갱신합니다. 순서가 되면 JWT 토큰이 발급됩니다.',
  querystring: {
    type: 'object',
    properties: {
      ticketId: { type: 'string', description: '대기열 진입 시 발급받은 티켓 ID. 브라우저는 생략하면 ticketId 쿠키를 사용합니다.' },
    },
  },
  response: {
    200: {
      description: '성공 응답',
      type: 'object',
      properties: {
        status: { type: 'string', enum: [QueueStatus.READY, QueueStatus.WAITING], description: 'READY: 입장 가능 / WAITING: 대기 중' },
        token: { type: 'string', description: 'READY 상태일 때 발급되는 JWT 토큰' },
        destination: { type: 'string', description: 'READY 상태일 때 이동할 목적지 URL' },
        position: { type: 'number', description: 'WAITING 상태일 때의 현재 대기 순번' },
      },
    },
    400: {
      description: 'ticketId 누락',
      type: 'object',
      properties: { error: { type: 'string' } },
    },
    404: {
      description: '티켓 미존재 또는 만료',
      type: 'object',
      properties: { error: { type: 'string' } },
    },
  },
} as const;

// ──────────────────────────────────────────────
// Route Handlers
// ──────────────────────────────────────────────

export default async function queueRoutes(fastify: FastifyInstance) {
  /**
   * POST /api/queue/join
   * 수용 가능 인원이 남아있고 대기열이 비어있으면 BYPASS, 아니면 WAIT
   */
  fastify.post<{ Reply: JoinBypassResponse | JoinWaitResponse }>('/api/queue/join', { schema: joinSchema }, async (_request, reply) => {
    const ticket = await joinQueue(fastify.redis);

    if (ticket.admitted) {
      const token = signEntranceToken(fastify, ticket.ticketId, ticket.seatExpiresAt);
      return reply.send({ status: QueueStatus.BYPASS, token });
    }

    return reply.send({ status: QueueStatus.WAIT, ticketId: ticket.ticketId, position: ticket.position });
  });

  /**
   * GET /api/queue/status
   * 대기 중인 사용자의 순번을 갱신하거나 입장 준비 상태를 반환
   */
  fastify.get<{ Querystring: { ticketId?: string }; Reply: StatusReadyResponse | StatusWaitingResponse | ErrorResponse }>(
    '/api/queue/status',
    { schema: statusSchema },
    async (request, reply) => {
      const ticketId = request.query.ticketId ?? request.cookies.ticketId;

      if (!ticketId) {
        return reply.status(400).send({ error: 'ticketId is required' });
      }

      const ticket = await readTicket(fastify.redis, ticketId);
      if (!ticket) {
        return reply.status(404).send({ error: 'Ticket not found or expired' });
      }

      if (ticket.admitted) {
        const token = signEntranceToken(fastify, ticketId, ticket.seatExpiresAt);
        reply.setCookie('access_token', token, {
          path: '/',
          httpOnly: true,
          secure: config.IS_PRODUCTION,
          sameSite: 'lax',
        });
        return reply.send({ status: QueueStatus.READY, token, destination: config.DESTINATION_URL });
      }

      return reply.send({ status: QueueStatus.WAITING, position: ticket.position });
    },
  );
}
