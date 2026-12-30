import fp from 'fastify-plugin';
import { FastifyInstance } from 'fastify';
import { config } from '../config/env';
import { admitWaiting } from '../queue';

async function schedulerPlugin(fastify: FastifyInstance) {
  const admissionInterval = setInterval(async () => {
    try {
      const { promoted, removed } = await admitWaiting(fastify.redis);
      if (promoted > 0 || removed > 0) {
        fastify.log.info(`[Admission] Promoted ${promoted} users, removed ${removed} abandoned tickets.`);
      }
    } catch (err) {
      fastify.log.error(err, '[Admission] Controller error');
    }
  }, config.ADMISSION_INTERVAL_MS);

  fastify.addHook('onClose', async () => {
    clearInterval(admissionInterval);
  });
}

export default fp(schedulerPlugin, {
  name: 'scheduler',
  dependencies: ['redis'],
});
