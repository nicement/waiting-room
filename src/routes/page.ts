import { FastifyInstance } from 'fastify';
import { config } from '../config/env';
import { signEntranceToken } from '../entrance-token';
import { joinQueue } from '../queue';

export default async function pageRoutes(fastify: FastifyInstance) {
  /**
   * GET /
   * Entry Gateway.
   * If BYPASS, issues token and redirects to DESTINATION_URL.
   * If WAIT, generates ticket and redirects to /waiting-room.
   */
  fastify.get('/', async (_request, reply) => {
    const ticket = await joinQueue(fastify.redis);

    if (ticket.admitted) {
      const token = signEntranceToken(fastify, ticket.ticketId, ticket.seatExpiresAt);
      reply.setCookie('access_token', token, {
        path: '/',
        httpOnly: true,
        secure: config.IS_PRODUCTION,
        sameSite: 'lax',
      });

      return reply.redirect(config.DESTINATION_URL);
    }

    reply.setCookie('ticketId', ticket.ticketId, {
      path: '/',
      httpOnly: true,
      secure: config.IS_PRODUCTION,
      sameSite: 'lax',
    });

    return reply.redirect(`/waiting-room`);
  });

  /**
   * GET /waiting-room
   * Serves the static HTML.
   */
  fastify.get('/waiting-room', async (request, reply) => {
    return reply.sendFile('index.html');
  });
}
