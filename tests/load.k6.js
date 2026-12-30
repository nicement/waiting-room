import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';

export const options = {
  vus: Number(__ENV.VUS || 10),
  duration: __ENV.DURATION || '60s',
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:join}': [],
    'http_req_duration{name:status}': [],
  },
};

/** 진입 1회와 순번 조회 3회를 쉬지 않고 반복한다. 다 돌면 떠난 대기자로 남는다. */
export default function () {
  const joined = http.post(`${BASE_URL}/api/queue/join`, null, { tags: { name: 'join' } });
  if (!check(joined, { 'join: WAIT': (res) => res.status === 200 && res.json('status') === 'WAIT' })) return;

  for (let i = 0; i < 3; i++) {
    const status = http.get(`${BASE_URL}/api/queue/status?ticketId=${joined.json('ticketId')}`, { tags: { name: 'status' } });
    check(status, { 'status: WAITING': (res) => res.status === 200 && res.json('status') === 'WAITING' });
  }
}
