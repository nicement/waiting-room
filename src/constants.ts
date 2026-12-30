/**
 * Redis Key Patterns
 * 모든 Redis 키를 중앙에서 관리하여 오타로 인한 런타임 버그를 원천 차단합니다.
 */
export const REDIS_KEYS = {
  /** ZSET: ticketId → 자리 만료 시각(ms) */
  ACTIVE_USERS: 'system:active_users',
  /** ZSET: ticketId → 진입 순번 */
  WAIT_QUEUE: 'system:wait_queue',
  /** ZSET: ticketId → 이탈로 판정할 시각(ms) */
  HEARTBEATS: 'system:heartbeats',
  /** 진입 순번 카운터 */
  SEQUENCE: 'system:sequence',
} as const;
